"""First-party learning activity; never stores text content or authentication tokens."""

import json
import math
import re
import uuid
from datetime import datetime, timedelta, timezone

IDLE_MINUTES = 30
RETENTION_DAYS = 90
EVENT_NAMES = {
    "page_view", "language_selected", "text_opened", "alphabet_opened",
    "letter_opened", "letter_focused", "lesson_started", "section_completed",
    "answer_submitted", "lesson_completed", "review_completed", "audio_played",
}
ENUM_FIELDS = {
    "language": {"arabic", "hebrew", "greek"},
    "view": {"script", "text", "read"},
    "source_type": {"book", "pasted", "library", "saved", "saved_text"},
    "form": {"standard", "final", "dagesh", "final_dagesh", "isolated", "initial", "medial", "lowercase", "uppercase"},
    "stage": {"intro", "isolated", "word", "phrase", "report"},
    "audio_kind": {"name", "example", "word", "other"},
}


def iso(moment):
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def millis(moment):
    return round(moment.timestamp() * 1000)


def validate_activity(payload, now):
    if not isinstance(payload, dict) or set(payload) - {"batch_id", "events", "intervals"}:
        raise ValueError("Invalid activity batch.")
    try:
        batch_id = str(uuid.UUID(payload["batch_id"]))
    except (KeyError, ValueError, TypeError, AttributeError):
        raise ValueError("A valid activity batch ID is required.") from None
    events, intervals = payload.get("events", []), payload.get("intervals", [])
    if not isinstance(events, list) or len(events) > 50 or not isinstance(intervals, list) or len(intervals) > 20:
        raise ValueError("Activity batch is too large.")
    now_ms = millis(now)

    def timestamp(value):
        if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value):
            raise ValueError("Invalid activity timestamp.")
        # Old/offline activity is discarded, not assigned to a later visit.
        return int(min(value, now_ms)) if now_ms - 120_000 <= value <= now_ms + 5_000 else None

    clean_events = []
    for event in events:
        if not isinstance(event, dict) or set(event) != {"name", "at", "details"} or not isinstance(event["name"], str) or event["name"] not in EVENT_NAMES:
            raise ValueError("Unknown activity event.")
        at = timestamp(event["at"])
        details = event["details"]
        if not isinstance(details, dict):
            raise ValueError("Invalid event details.")
        for key, value in details.items():
            if key in ENUM_FIELDS:
                valid = isinstance(value, str) and value in ENUM_FIELDS[key]
            elif key in {"letter_key", "text_id", "book_id", "corpus_id"}:
                valid = isinstance(value, str) and bool(re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", value))
            elif key in {"chapter", "round"}:
                valid = type(value) is int and 0 <= value <= 10_000
            elif key in {"correct", "review", "absent"}:
                valid = type(value) is bool
            else:
                valid = False
            if not valid:
                raise ValueError("Unsupported event detail.")
        if at is not None:
            clean_events.append({"name": event["name"], "at": at, "details": details})
    clean_intervals = []
    for interval in intervals:
        if not isinstance(interval, list) or len(interval) != 2:
            raise ValueError("Invalid active interval.")
        start, end = map(timestamp, interval)
        if start is None or end is None:
            continue
        if not 0 <= end - start <= 60_000:
            raise ValueError("Active intervals must be at most one minute.")
        if end > start:
            clean_intervals.append((start, end))
    return batch_id, clean_events, clean_intervals


class ActivityStoreMixin:
    def initialize_activity(self):
        statements = [
            """CREATE TABLE IF NOT EXISTS learning_owners (
                owner_key TEXT PRIMARY KEY,
                user_id TEXT REFERENCES app_users(user_id) ON DELETE CASCADE,
                anonymous_id TEXT,
                updated_at TEXT NOT NULL, closed_at TEXT
            )""",
            """CREATE TABLE IF NOT EXISTS learning_sessions (
                session_id TEXT PRIMARY KEY,
                owner_key TEXT NOT NULL REFERENCES learning_owners(owner_key) ON DELETE CASCADE,
                user_id TEXT REFERENCES app_users(user_id) ON DELETE CASCADE,
                anonymous_id TEXT,
                started_at TEXT NOT NULL, last_activity_at TEXT NOT NULL,
                ended_at TEXT, end_kind TEXT, end_reason TEXT,
                active_ms BIGINT NOT NULL DEFAULT 0
            )""",
            "CREATE UNIQUE INDEX IF NOT EXISTS learning_one_open_session ON learning_sessions(owner_key) WHERE ended_at IS NULL",
            "CREATE INDEX IF NOT EXISTS learning_user_time ON learning_sessions(user_id, started_at)",
            "CREATE INDEX IF NOT EXISTS learning_session_time ON learning_sessions(started_at)",
            """CREATE TABLE IF NOT EXISTS learning_batches (
                owner_key TEXT NOT NULL REFERENCES learning_owners(owner_key) ON DELETE CASCADE,
                batch_id TEXT NOT NULL,
                session_id TEXT NOT NULL REFERENCES learning_sessions(session_id) ON DELETE CASCADE,
                PRIMARY KEY(owner_key, batch_id)
            )""",
            """CREATE TABLE IF NOT EXISTS learning_events (
                event_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES learning_sessions(session_id) ON DELETE CASCADE,
                occurred_at TEXT NOT NULL, received_at TEXT NOT NULL,
                event_name TEXT NOT NULL, details_json TEXT NOT NULL
            )""",
            "CREATE INDEX IF NOT EXISTS learning_event_time ON learning_events(session_id, occurred_at)",
            """CREATE TABLE IF NOT EXISTS learning_intervals (
                interval_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES learning_sessions(session_id) ON DELETE CASCADE,
                start_ms BIGINT NOT NULL, end_ms BIGINT NOT NULL
            )""",
            "CREATE INDEX IF NOT EXISTS learning_interval_time ON learning_intervals(session_id, start_ms, end_ms)",
        ]
        with self.connect() as connection:
            for sql in statements:
                self.execute(connection, sql)

    def _expire_learning_sessions(self, connection, now, owner_key=None):
        sql = """UPDATE learning_sessions SET ended_at = last_activity_at,
                 end_kind = 'estimated', end_reason = 'inactivity'
                 WHERE ended_at IS NULL AND last_activity_at <= ?"""
        params = [iso(now - timedelta(minutes=IDLE_MINUTES))]
        if owner_key:
            sql += " AND owner_key = ?"
            params.append(owner_key)
        self.execute(connection, sql, params)

    def cleanup_activity(self, now=None):
        now = now or datetime.now(timezone.utc)
        cutoff = iso(now - timedelta(days=RETENTION_DAYS))
        with self.connect() as connection:
            self._expire_learning_sessions(connection, now)
            self.execute(connection, "DELETE FROM learning_sessions WHERE started_at < ? AND ended_at IS NOT NULL", (cutoff,))
            self.execute(connection, "DELETE FROM learning_owners WHERE updated_at < ? AND NOT EXISTS (SELECT 1 FROM learning_sessions WHERE learning_sessions.owner_key = learning_owners.owner_key)", (cutoff,))

    def record_activity(self, owner_key, user_id, anonymous_id, payload, now=None):
        now = now or datetime.now(timezone.utc)
        batch_id, events, intervals = validate_activity(payload, now)
        with self.connect() as connection:
            # Serialize tabs and retries for the same browser identity.
            if self.kind == "sqlite":
                self.execute(connection, "BEGIN IMMEDIATE")
            self.execute(connection, "INSERT INTO learning_owners (owner_key, user_id, anonymous_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner_key) DO NOTHING", (owner_key, user_id, anonymous_id, iso(now)))
            lock_sql = "SELECT * FROM learning_owners WHERE owner_key = ?" + (" FOR UPDATE" if self.kind == "postgres" else "")
            owner = self.execute(connection, lock_sql, (owner_key,)).fetchone()
            if owner["user_id"] != user_id or owner["anonymous_id"] != anonymous_id:
                raise ValueError("Activity owner mismatch.")
            existing = self.execute(connection, "SELECT session_id FROM learning_batches WHERE owner_key = ? AND batch_id = ?", (owner_key, batch_id)).fetchone()
            if existing:
                saved = self.execute(connection, "SELECT active_ms FROM learning_sessions WHERE session_id = ?", (existing["session_id"],)).fetchone()
                return {"session_id": existing["session_id"], "duplicate": True, "active_seconds": saved["active_ms"] / 1000}
            if owner["closed_at"]:
                return {"session_id": None, "closed": True}
            self._expire_learning_sessions(connection, now, owner_key)
            if not events and not intervals:
                return {"session_id": None}
            row = self.execute(connection, "SELECT * FROM learning_sessions WHERE owner_key = ? AND ended_at IS NULL", (owner_key,)).fetchone()
            points = [event["at"] for event in events] + [point for interval in intervals for point in interval]
            first = datetime.fromtimestamp(min(points) / 1000, timezone.utc)
            last = datetime.fromtimestamp(max(points) / 1000, timezone.utc)
            if row:
                session_id = row["session_id"]
                # A late batch cannot backdate a new session or extend a closed one.
                session_start = millis(datetime.fromisoformat(row["started_at"]))
                last = max(last, datetime.fromisoformat(row["last_activity_at"]))
            else:
                session_id, session_start = str(uuid.uuid4()), min(points)
                self.execute(connection, "INSERT INTO learning_sessions (session_id, owner_key, user_id, anonymous_id, started_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?)", (session_id, owner_key, user_id, anonymous_id, iso(first), iso(last)))
            self.execute(connection, "INSERT INTO learning_batches (owner_key, batch_id, session_id) VALUES (?, ?, ?)", (owner_key, batch_id, session_id))
            for event in events:
                if event["at"] >= session_start:
                    self.execute(connection, "INSERT INTO learning_events (event_id, session_id, occurred_at, received_at, event_name, details_json) VALUES (?, ?, ?, ?, ?, ?)", (str(uuid.uuid4()), session_id, iso(datetime.fromtimestamp(event["at"] / 1000, timezone.utc)), iso(now), event["name"], json.dumps(event["details"], separators=(",", ":"))))
            for start, end in intervals:
                start = max(start, session_start)
                if end <= start:
                    continue
                overlapping = self.execute(connection, "SELECT * FROM learning_intervals WHERE session_id = ? AND start_ms <= ? AND end_ms >= ?", (session_id, end, start)).fetchall()
                for other in overlapping:
                    start, end = min(start, other["start_ms"]), max(end, other["end_ms"])
                    self.execute(connection, "DELETE FROM learning_intervals WHERE interval_id = ?", (other["interval_id"],))
                self.execute(connection, "INSERT INTO learning_intervals (interval_id, session_id, start_ms, end_ms) VALUES (?, ?, ?, ?)", (str(uuid.uuid4()), session_id, start, end))
            total = self.execute(connection, "SELECT COALESCE(SUM(end_ms - start_ms), 0) AS total FROM learning_intervals WHERE session_id = ?", (session_id,)).fetchone()["total"]
            self.execute(connection, "UPDATE learning_sessions SET last_activity_at = ?, active_ms = ? WHERE session_id = ?", (iso(last), total, session_id))
            self.execute(connection, "UPDATE learning_owners SET updated_at = ? WHERE owner_key = ?", (iso(now), owner_key))
        return {"session_id": session_id, "duplicate": False, "active_seconds": total / 1000}

    def end_learning_session(self, owner_key, reason="logout", now=None):
        now = now or datetime.now(timezone.utc)
        with self.connect() as connection:
            if self.kind == "sqlite":
                self.execute(connection, "BEGIN IMMEDIATE")
            else:
                self.execute(connection, "SELECT owner_key FROM learning_owners WHERE owner_key = ? FOR UPDATE", (owner_key,)).fetchone()
            self.execute(connection, "UPDATE learning_owners SET closed_at = ? WHERE owner_key = ?", (iso(now), owner_key))
            self._expire_learning_sessions(connection, now, owner_key)
            self.execute(connection, "UPDATE learning_sessions SET ended_at = ?, last_activity_at = ?, end_kind = 'confirmed', end_reason = ? WHERE owner_key = ? AND ended_at IS NULL", (iso(now), iso(now), reason, owner_key))

    def learning_history(self, user_id=None):
        self.cleanup_activity()
        where, params = (" WHERE user_id = ?", (user_id,)) if user_id else ("", ())
        with self.connect() as connection:
            sessions = self.execute(connection, "SELECT session_id, user_id, anonymous_id, started_at, last_activity_at, ended_at, end_kind, end_reason, active_ms FROM learning_sessions" + where + " ORDER BY started_at", params).fetchall()
            result = []
            for row in sessions:
                session = dict(row)
                end = session["ended_at"] or session["last_activity_at"]
                session["duration_seconds"] = max(0, (datetime.fromisoformat(end) - datetime.fromisoformat(session["started_at"])).total_seconds())
                session["active_seconds"] = session.pop("active_ms") / 1000
                events = self.execute(connection, "SELECT occurred_at, received_at, event_name, details_json FROM learning_events WHERE session_id = ? ORDER BY occurred_at, event_id", (session["session_id"],)).fetchall()
                session["events"] = [{"occurred_at": event["occurred_at"], "received_at": event["received_at"], "action": event["event_name"], "details": json.loads(event["details_json"])} for event in events]
                result.append(session)
        return result
