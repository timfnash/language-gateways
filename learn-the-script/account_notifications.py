"""Durable new-account notifications, delivered by the optional Resend worker."""

import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from email.utils import parseaddr
from urllib.error import HTTPError
from urllib.request import Request, urlopen

RECIPIENT = "support@languagegateways.com"


def timestamp(moment):
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds")


def notification_config():
    if os.environ.get("EMAIL_DELIVERY_DISABLED", "").lower() == "true":
        return None
    key = os.environ.get("RESEND_API_KEY", "").strip()
    sender = os.environ.get("ACCOUNT_NOTIFICATION_FROM", "").strip()
    address = parseaddr(sender)[1]
    if not key or not sender or "@" not in address or any(char in sender for char in "\r\n"):
        return None
    return {"api_key": key, "sender": sender}


class AccountNotificationMixin:
    def initialize_notifications(self):
        with self.connect() as connection:
            self.execute(connection, """CREATE TABLE IF NOT EXISTS account_notifications (
                user_id TEXT PRIMARY KEY REFERENCES app_users(user_id) ON DELETE CASCADE,
                email TEXT NOT NULL, sign_in_method TEXT NOT NULL, created_at TEXT NOT NULL,
                first_attempt_at TEXT, next_attempt_at TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                lease_token TEXT, lease_expires_at TEXT,
                payload_json TEXT, sent_at TEXT, provider_message_id TEXT, last_error TEXT
            )""")
            self.execute(connection, "CREATE INDEX IF NOT EXISTS account_notifications_due ON account_notifications(next_attempt_at)")

    def queue_account_notification(self, connection, user_id, email, sign_in_method, created_at):
        # Called in the account-creation transaction; reauthentication never queues.
        self.execute(connection, """INSERT INTO account_notifications
            (user_id, email, sign_in_method, created_at, next_attempt_at)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO NOTHING""",
            (user_id, email, sign_in_method, created_at, created_at))

    def account_notification_history(self, user_id):
        with self.connect() as connection:
            rows = self.execute(connection, "SELECT email, sign_in_method, created_at, attempts, sent_at, provider_message_id, last_error FROM account_notifications WHERE user_id = ?", (user_id,)).fetchall()
        return [dict(row) for row in rows]

    def claim_account_notification(self, sender, now=None):
        now = now or datetime.now(timezone.utc)
        with self.connect() as connection:
            if self.kind == "sqlite":
                self.execute(connection, "BEGIN IMMEDIATE")
            sql = """SELECT * FROM account_notifications
                WHERE sent_at IS NULL AND next_attempt_at <= ?
                AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
                ORDER BY created_at LIMIT 1"""
            if self.kind == "postgres":
                sql += " FOR UPDATE SKIP LOCKED"
            row = self.execute(connection, sql, (timestamp(now), timestamp(now))).fetchone()
            if not row:
                return None
            job = dict(row)
            # Resend retains idempotency keys for 24 hours. Stop before expiry
            # rather than risking a second email after an ambiguous timeout.
            if job["first_attempt_at"] and now - datetime.fromisoformat(job["first_attempt_at"]) >= timedelta(hours=23):
                self.execute(connection, "UPDATE account_notifications SET next_attempt_at = NULL, last_error = 'retry_window_expired', lease_token = NULL, lease_expires_at = NULL WHERE user_id = ?", (job["user_id"],))
                return None
            payload = json.loads(job["payload_json"]) if job["payload_json"] else {
                "from": sender,
                "to": [RECIPIENT],
                "subject": "New Language Gateways account",
                "text": "A new Language Gateways account was created.\n\n"
                    f"User ID: {job['user_id']}\nEmail: {job['email']}\n"
                    f"Sign-in method: {job['sign_in_method']}\nCreated (UTC): {job['created_at']}\n",
            }
            lease = str(uuid.uuid4())
            self.execute(connection, """UPDATE account_notifications
                SET attempts = attempts + 1, first_attempt_at = COALESCE(first_attempt_at, ?),
                    lease_token = ?, lease_expires_at = ?, payload_json = ? WHERE user_id = ?""",
                (timestamp(now), lease, timestamp(now + timedelta(minutes=2)), json.dumps(payload), job["user_id"]))
            return {"user_id": job["user_id"], "lease_token": lease, "attempts": job["attempts"] + 1, "payload": payload}

    def finish_account_notification(self, job, message_id=None, error=None, now=None):
        now = now or datetime.now(timezone.utc)
        retry_at = timestamp(now + timedelta(seconds=min(3600, 30 * 2 ** min(job["attempts"], 7)))) if error else None
        with self.connect() as connection:
            self.execute(connection, """UPDATE account_notifications
                SET sent_at = ?, provider_message_id = ?, last_error = ?, next_attempt_at = ?,
                    lease_token = NULL, lease_expires_at = NULL
                WHERE user_id = ? AND lease_token = ?""",
                (None if error else timestamp(now), message_id, error, retry_at, job["user_id"], job["lease_token"]))


def deliver_account_notifications(store, config, limit=5):
    if not config:
        return 0
    sent = 0
    for _ in range(limit):
        job = store.claim_account_notification(config["sender"])
        if not job:
            break
        try:
            request = Request("https://api.resend.com/emails", method="POST",
                data=json.dumps(job["payload"]).encode("utf-8"), headers={
                    "Authorization": f"Bearer {config['api_key']}",
                    "Content-Type": "application/json",
                    "User-Agent": "LanguageGateways/1.0",
                    "Idempotency-Key": f"new-account/{job['user_id']}",
                })
            with urlopen(request, timeout=10) as response:
                result = json.loads(response.read())
            if not isinstance(result.get("id"), str) or not result["id"]:
                raise ValueError("Missing provider message ID")
        except Exception as error:
            # Provider responses can contain personal data; retain only a safe code.
            code = f"http_{error.code}" if isinstance(error, HTTPError) else type(error).__name__
            store.finish_account_notification(job, error=code)
        else:
            store.finish_account_notification(job, message_id=result["id"])
            sent += 1
    return sent
