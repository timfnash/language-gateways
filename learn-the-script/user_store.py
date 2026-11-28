"""Durable account, progress, and saved-text storage.

The public learning corpus remains in the bundled SQLite database.  This store
is deliberately separate so production can use Railway Postgres while local
development remains a single-command SQLite setup.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from activity_store import ActivityStoreMixin
from account_notifications import AccountNotificationMixin


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class DuplicateAccountError(ValueError):
    """Raised when a username or email is already attached to an account."""


class UserStore(ActivityStoreMixin, AccountNotificationMixin):
    """Small SQL store compatible with SQLite and PostgreSQL."""

    def __init__(self, database_url: str | None = None, project_dir: str | None = None):
        base = Path(project_dir or Path(__file__).resolve().parent)
        self.database_url = database_url or os.environ.get("DATABASE_URL") or f"sqlite:///{base / 'user_data.dev.db'}"
        if self.database_url.startswith(("postgres://", "postgresql://")):
            self.kind = "postgres"
        elif self.database_url.startswith("sqlite:///"):
            self.kind = "sqlite"
            self.sqlite_path = self.database_url.removeprefix("sqlite:///")
        else:
            raise ValueError("DATABASE_URL must use postgresql:// or sqlite:///")

    @contextmanager
    def connect(self):
        if self.kind == "postgres":
            import psycopg
            from psycopg.rows import dict_row

            connection = psycopg.connect(self.database_url, row_factory=dict_row)
        else:
            connection = sqlite3.connect(self.sqlite_path)
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def execute(self, connection, sql: str, params=()):
        if self.kind == "postgres":
            sql = sql.replace("?", "%s")
        return connection.execute(sql, params)

    def initialize(self):
        statements = (
            """
            CREATE TABLE IF NOT EXISTS app_users (
                user_id TEXT PRIMARY KEY,
                google_subject TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL,
                display_name TEXT NOT NULL,
                avatar_url TEXT,
                auto_skip_completed INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                last_login_at TEXT NOT NULL
            )
            """,
            "CREATE INDEX IF NOT EXISTS app_users_email_idx ON app_users(email)",
            "CREATE UNIQUE INDEX IF NOT EXISTS app_users_email_unique_idx ON app_users(LOWER(email))",
            """
            CREATE TABLE IF NOT EXISTS password_credentials (
                user_id TEXT PRIMARY KEY REFERENCES app_users(user_id) ON DELETE CASCADE,
                username TEXT NOT NULL,
                username_normalized TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                password_changed_at TEXT NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS app_sessions (
                session_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
                csrf_token TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            )
            """,
            "CREATE INDEX IF NOT EXISTS app_sessions_user_idx ON app_sessions(user_id)",
            """
            CREATE TABLE IF NOT EXISTS oauth_states (
                state_hash TEXT PRIMARY KEY,
                code_verifier TEXT NOT NULL,
                nonce TEXT NOT NULL,
                return_to TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS lesson_progress (
                user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
                language_key TEXT NOT NULL,
                alphabet_version TEXT NOT NULL,
                letter_key TEXT NOT NULL,
                form_type TEXT NOT NULL,
                completed_at TEXT NOT NULL,
                PRIMARY KEY (user_id, language_key, alphabet_version, letter_key, form_type)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS word_progress (
                user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
                language_key TEXT NOT NULL,
                corpus_key TEXT NOT NULL,
                normalized_word TEXT NOT NULL,
                completed_at TEXT NOT NULL,
                unlocked_at TEXT,
                last_reviewed_at TEXT,
                review_count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (user_id, language_key, corpus_key, normalized_word)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS saved_texts (
                text_id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
                language_key TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                source_url TEXT,
                source_note TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                CHECK (source_url IS NOT NULL OR source_note IS NOT NULL)
            )
            """,
            "CREATE INDEX IF NOT EXISTS saved_texts_owner_language_idx ON saved_texts(user_id, language_key, updated_at)",
            """
            CREATE TABLE IF NOT EXISTS reader_positions (
                user_id TEXT PRIMARY KEY REFERENCES app_users(user_id) ON DELETE CASCADE,
                text_kind TEXT NOT NULL,
                text_reference TEXT NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS auth_attempts (
                attempt_key TEXT PRIMARY KEY,
                failure_count INTEGER NOT NULL,
                window_started TEXT NOT NULL,
                blocked_until TEXT,
                updated_at TEXT NOT NULL
            )
            """,
        )
        with self.connect() as connection:
            for statement in statements:
                self.execute(connection, statement)
            self.execute(connection, """
                CREATE TABLE IF NOT EXISTS shared_user_ids (
                    auth_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL UNIQUE REFERENCES app_users(user_id) ON DELETE CASCADE
                )
            """)
            # Add history without inventing dates for existing completions.
            history_columns = {"unlocked_at": "TEXT", "last_reviewed_at": "TEXT", "review_count": "INTEGER NOT NULL DEFAULT 0"}
            if self.kind == "sqlite":
                columns = {row["name"] for row in self.execute(connection, "PRAGMA table_info(lesson_progress)").fetchall()}
                for name, definition in history_columns.items():
                    if name not in columns:
                        self.execute(connection, f"ALTER TABLE lesson_progress ADD COLUMN {name} {definition}")
            else:
                for name, definition in history_columns.items():
                    self.execute(connection, f"ALTER TABLE lesson_progress ADD COLUMN IF NOT EXISTS {name} {definition}")

        self.initialize_activity()
        self.initialize_notifications()

    def shared_user(self, auth_id, email, display_name):
        """Resolve by the verified Auth UUID. An email match alone never claims legacy progress."""
        now = utc_now()
        with self.connect() as connection:
            linked = self.execute(connection, "SELECT user_id FROM shared_user_ids WHERE auth_id = ?", (auth_id,)).fetchone()
            if linked:
                user_id = linked["user_id"]
                self.execute(connection, "UPDATE app_users SET last_login_at = ? WHERE user_id = ?", (now, user_id))
            else:
                collision = self.execute(connection, "SELECT 1 FROM app_users WHERE LOWER(email) = ?", (email,)).fetchone()
                if collision:
                    raise DuplicateAccountError("This account needs its existing Learn the Script profile linked.")
                user_id = auth_id
                self.execute(connection, """
                    INSERT INTO app_users
                    (user_id, google_subject, email, display_name, avatar_url, auto_skip_completed, created_at, updated_at, last_login_at)
                    VALUES (?, ?, ?, ?, NULL, 1, ?, ?, ?)
                    ON CONFLICT (user_id) DO NOTHING
                """, (user_id, f"shared:{auth_id}", email, display_name, now, now, now))
                self.execute(connection, """
                    INSERT INTO shared_user_ids (auth_id, user_id)
                    SELECT ?, user_id FROM app_users WHERE user_id = ? AND google_subject = ?
                    ON CONFLICT (auth_id) DO NOTHING
                """, (auth_id, user_id, f"shared:{auth_id}"))
                if not self.execute(connection, "SELECT 1 FROM shared_user_ids WHERE auth_id = ?", (auth_id,)).fetchone():
                    raise DuplicateAccountError("This account needs its existing Learn the Script profile linked.")
        return self.get_user(user_id)

    def shared_login_email(self, identifier):
        if "@" in identifier:
            return identifier
        with self.connect() as connection:
            row = self.execute(connection, """
                SELECT u.email FROM password_credentials c
                JOIN app_users u USING (user_id) JOIN shared_user_ids s USING (user_id)
                WHERE c.username_normalized = ?
            """, (identifier,)).fetchone()
        return row["email"] if row else None

    def cleanup_expired(self, now: str | None = None):
        now = now or utc_now()
        stale_attempts = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(timespec="seconds")
        with self.connect() as connection:
            self.execute(connection, "DELETE FROM app_sessions WHERE expires_at <= ?", (now,))
            self.execute(connection, "DELETE FROM oauth_states WHERE expires_at <= ?", (now,))
            self.execute(connection, "DELETE FROM auth_attempts WHERE updated_at <= ?", (stale_attempts,))

    def create_oauth_state(self, state: str, verifier: str, nonce: str, return_to: str, expires_at: str):
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                "INSERT INTO oauth_states (state_hash, code_verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
                (token_hash(state), verifier, nonce, return_to, now, expires_at),
            )

    def consume_oauth_state(self, state: str, now: str | None = None):
        now = now or utc_now()
        digest = token_hash(state)
        with self.connect() as connection:
            row = self.execute(
                connection,
                "SELECT * FROM oauth_states WHERE state_hash = ? AND expires_at > ?",
                (digest, now),
            ).fetchone()
            self.execute(connection, "DELETE FROM oauth_states WHERE state_hash = ?", (digest,))
        return dict(row) if row else None

    def upsert_google_user(self, subject: str, email: str, display_name: str, avatar_url: str | None):
        now = utc_now()
        email = email.strip().lower()
        try:
            with self.connect() as connection:
                row = self.execute(
                    connection, "SELECT * FROM app_users WHERE google_subject = ?", (subject,)
                ).fetchone()
                if row:
                    self.execute(
                        connection,
                        """
                        UPDATE app_users
                        SET email = ?, avatar_url = ?, updated_at = ?, last_login_at = ?
                        WHERE user_id = ?
                        """,
                        (email, avatar_url, now, now, row["user_id"]),
                    )
                    user_id = row["user_id"]
                else:
                    existing = self.execute(
                        connection, "SELECT user_id FROM app_users WHERE LOWER(email) = ?", (email,)
                    ).fetchone()
                    if existing:
                        raise DuplicateAccountError("An account already uses this email address.")
                    user_id = str(uuid.uuid4())
                    self.execute(
                        connection,
                        """
                        INSERT INTO app_users
                        (user_id, google_subject, email, display_name, avatar_url, auto_skip_completed, created_at, updated_at, last_login_at)
                        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
                        """,
                        (user_id, subject, email, display_name, avatar_url, now, now, now),
                    )
                    self.queue_account_notification(connection, user_id, email, "Google", now)
        except DuplicateAccountError:
            raise
        except Exception as error:
            if isinstance(error, sqlite3.IntegrityError) or getattr(error, "sqlstate", None) == "23505":
                raise DuplicateAccountError("An account already uses this email address.") from error
            raise
        return self.get_user(user_id)

    def create_password_user(self, username: str | None, email: str, display_name: str, password_hash: str):
        now = utc_now()
        email = email.strip().lower()
        username = username.strip().lower() if username else email
        user_id = str(uuid.uuid4())
        try:
            with self.connect() as connection:
                duplicate = self.execute(
                    connection,
                    """
                    SELECT 1 FROM app_users WHERE LOWER(email) = ?
                    UNION ALL
                    SELECT 1 FROM password_credentials WHERE username_normalized = ?
                    LIMIT 1
                    """,
                    (email, username),
                ).fetchone()
                if duplicate:
                    raise DuplicateAccountError("An account already uses this email address.")
                self.execute(
                    connection,
                    """
                    INSERT INTO app_users
                    (user_id, google_subject, email, display_name, avatar_url, auto_skip_completed, created_at, updated_at, last_login_at)
                    VALUES (?, ?, ?, ?, NULL, 1, ?, ?, ?)
                    """,
                    (user_id, f"local:{user_id}", email, display_name, now, now, now),
                )
                self.execute(
                    connection,
                    """
                    INSERT INTO password_credentials
                    (user_id, username, username_normalized, password_hash, created_at, password_changed_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, username, username, password_hash, now, now),
                )
                self.queue_account_notification(connection, user_id, email, "Email and password", now)
        except DuplicateAccountError:
            raise
        except Exception as error:
            if isinstance(error, sqlite3.IntegrityError) or getattr(error, "sqlstate", None) == "23505":
                raise DuplicateAccountError("An account already uses this email address.") from error
            raise
        return self.get_user(user_id)

    def password_identity(self, identifier: str):
        normalized = identifier.strip().lower()
        with self.connect() as connection:
            row = self.execute(
                connection,
                """
                SELECT u.user_id, credential.password_hash
                FROM app_users AS u
                JOIN password_credentials AS credential USING (user_id)
                WHERE credential.username_normalized = ? OR LOWER(u.email) = ?
                LIMIT 1
                """,
                (normalized, normalized),
            ).fetchone()
        return dict(row) if row else None

    def record_password_login(self, user_id: str, password_hash: str | None = None):
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                "UPDATE app_users SET last_login_at = ?, updated_at = ? WHERE user_id = ?",
                (now, now, user_id),
            )
            if password_hash:
                self.execute(
                    connection,
                    "UPDATE password_credentials SET password_hash = ?, password_changed_at = ? WHERE user_id = ?",
                    (password_hash, now, user_id),
                )

    def get_user(self, user_id: str):
        with self.connect() as connection:
            row = self.execute(
                connection,
                """
                SELECT u.*, credential.username
                FROM app_users AS u
                LEFT JOIN password_credentials AS credential USING (user_id)
                WHERE u.user_id = ?
                """,
                (user_id,),
            ).fetchone()
        return self._public_user(row) if row else None

    def update_user(self, user_id: str, display_name: str, auto_skip_completed: bool):
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                "UPDATE app_users SET display_name = ?, auto_skip_completed = ?, updated_at = ? WHERE user_id = ?",
                (display_name, int(auto_skip_completed), now, user_id),
            )
        return self.get_user(user_id)

    def delete_user(self, user_id: str):
        with self.connect() as connection:
            cursor = self.execute(connection, "DELETE FROM app_users WHERE user_id = ?", (user_id,))
        return cursor.rowcount > 0

    def create_session(self, token: str, user_id: str, csrf_token: str, expires_at: str):
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                "INSERT INTO app_sessions (session_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
                (token_hash(token), user_id, csrf_token, now, expires_at),
            )

    def session_user(self, token: str, now: str | None = None):
        if not token:
            return None
        now = now or utc_now()
        with self.connect() as connection:
            row = self.execute(
                connection,
                """
                SELECT u.*, credential.username, login_session.csrf_token, login_session.expires_at
                FROM app_sessions AS login_session
                JOIN app_users AS u USING (user_id)
                LEFT JOIN password_credentials AS credential USING (user_id)
                WHERE login_session.session_hash = ? AND login_session.expires_at > ?
                """,
                (token_hash(token), now),
            ).fetchone()
        if not row:
            return None
        payload = self._public_user(row)
        payload["csrf_token"] = row["csrf_token"]
        return payload

    def delete_session(self, token: str):
        if not token:
            return
        with self.connect() as connection:
            self.execute(connection, "DELETE FROM app_sessions WHERE session_hash = ?", (token_hash(token),))

    def auth_allowed(self, attempt_keys: list[str], now: str | None = None):
        now = now or utc_now()
        if not attempt_keys:
            return True
        placeholders = ", ".join("?" for _ in attempt_keys)
        with self.connect() as connection:
            row = self.execute(
                connection,
                f"SELECT 1 FROM auth_attempts WHERE attempt_key IN ({placeholders}) AND blocked_until > ? LIMIT 1",
                (*attempt_keys, now),
            ).fetchone()
        return row is None

    def record_auth_failure(self, attempt_keys: list[str], *, limit: int = 8, window_minutes: int = 15):
        now_dt = datetime.now(timezone.utc)
        now = now_dt.isoformat(timespec="seconds")
        window_cutoff = (now_dt - timedelta(minutes=window_minutes)).isoformat(timespec="seconds")
        blocked_until = (now_dt + timedelta(minutes=window_minutes)).isoformat(timespec="seconds")
        blocked = False
        with self.connect() as connection:
            for attempt_key in attempt_keys:
                row = self.execute(
                    connection, "SELECT * FROM auth_attempts WHERE attempt_key = ?", (attempt_key,)
                ).fetchone()
                count = 1 if not row or row["window_started"] <= window_cutoff else int(row["failure_count"]) + 1
                window_started = now if count == 1 else row["window_started"]
                key_blocked_until = blocked_until if count >= limit else None
                self.execute(
                    connection,
                    """
                    INSERT INTO auth_attempts
                    (attempt_key, failure_count, window_started, blocked_until, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (attempt_key) DO UPDATE SET
                        failure_count = excluded.failure_count,
                        window_started = excluded.window_started,
                        blocked_until = excluded.blocked_until,
                        updated_at = excluded.updated_at
                    """,
                    (attempt_key, count, window_started, key_blocked_until, now),
                )
                blocked = blocked or key_blocked_until is not None
        return blocked

    def clear_auth_attempts(self, attempt_keys: list[str]):
        if not attempt_keys:
            return
        placeholders = ", ".join("?" for _ in attempt_keys)
        with self.connect() as connection:
            self.execute(
                connection,
                f"DELETE FROM auth_attempts WHERE attempt_key IN ({placeholders})",
                tuple(attempt_keys),
            )

    def list_progress(self, user_id: str, language_key: str, alphabet_version: str):
        with self.connect() as connection:
            rows = self.execute(
                connection,
                """
                SELECT letter_key, form_type, completed_at, unlocked_at, last_reviewed_at, review_count
                FROM lesson_progress
                WHERE user_id = ? AND language_key = ? AND alphabet_version = ?
                ORDER BY completed_at
                """,
                (user_id, language_key, str(alphabet_version)),
            ).fetchall()
        return [dict(row) for row in rows]

    def complete_lesson(self, user_id: str, language_key: str, alphabet_version: str, letter_key: str, form_type: str, record_review: bool = True):
        now = utc_now()
        conflict = "DO UPDATE SET completed_at = excluded.completed_at, last_reviewed_at = excluded.completed_at, review_count = lesson_progress.review_count + 1" if record_review else "DO NOTHING"
        with self.connect() as connection:
            self.execute(
                connection,
                f"""
                INSERT INTO lesson_progress
                (user_id, language_key, alphabet_version, letter_key, form_type, completed_at, unlocked_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (user_id, language_key, alphabet_version, letter_key, form_type)
                {conflict}
                """,
                (user_id, language_key, str(alphabet_version), letter_key, form_type, now, now if record_review else None),
            )
            row = self.execute(connection, "SELECT letter_key, form_type, completed_at, unlocked_at, last_reviewed_at, review_count FROM lesson_progress WHERE user_id = ? AND language_key = ? AND alphabet_version = ? AND letter_key = ? AND form_type = ?", (user_id, language_key, str(alphabet_version), letter_key, form_type)).fetchone()
            return dict(row)

    def add_progress_rows(self, user_id: str, rows):
        for row in rows:
            self.complete_lesson(user_id, **row, record_review=False)

    def list_word_progress(self, user_id: str, language_key: str):
        with self.connect() as connection:
            rows = self.execute(
                connection,
                """SELECT corpus_key, normalized_word, completed_at, unlocked_at,
                          last_reviewed_at, review_count
                   FROM word_progress WHERE user_id = ? AND language_key = ?
                   ORDER BY completed_at""",
                (user_id, language_key),
            ).fetchall()
        return [dict(row) for row in rows]

    def complete_word(self, user_id: str, language_key: str, corpus_key: str, normalized_word: str):
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                """INSERT INTO word_progress
                   (user_id, language_key, corpus_key, normalized_word, completed_at, unlocked_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT (user_id, language_key, corpus_key, normalized_word)
                   DO UPDATE SET completed_at = excluded.completed_at,
                     last_reviewed_at = excluded.completed_at,
                     review_count = word_progress.review_count + 1""",
                (user_id, language_key, corpus_key, normalized_word, now, now),
            )
            row = self.execute(
                connection,
                """SELECT corpus_key, normalized_word, completed_at, unlocked_at,
                          last_reviewed_at, review_count FROM word_progress
                   WHERE user_id = ? AND language_key = ? AND corpus_key = ? AND normalized_word = ?""",
                (user_id, language_key, corpus_key, normalized_word),
            ).fetchone()
        return dict(row)

    def list_saved_texts(self, user_id: str, language_key: str | None = None):
        sql = "SELECT * FROM saved_texts WHERE user_id = ?"
        params = [user_id]
        if language_key:
            sql += " AND language_key = ?"
            params.append(language_key)
        sql += " ORDER BY updated_at DESC, title"
        with self.connect() as connection:
            rows = self.execute(connection, sql, tuple(params)).fetchall()
        return [dict(row) for row in rows]

    def saved_text_count(self, user_id: str, language_key: str):
        with self.connect() as connection:
            row = self.execute(
                connection,
                "SELECT COUNT(*) AS count FROM saved_texts WHERE user_id = ? AND language_key = ?",
                (user_id, language_key),
            ).fetchone()
        return int(row["count"])

    def create_saved_text(self, user_id: str, language_key: str, title: str, content: str, source_url: str | None, source_note: str | None):
        text_id = str(uuid.uuid4())
        now = utc_now()
        with self.connect() as connection:
            self.execute(
                connection,
                """
                INSERT INTO saved_texts
                (text_id, user_id, language_key, title, content, source_url, source_note, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (text_id, user_id, language_key, title, content, source_url, source_note, now, now),
            )
        return self.get_saved_text(user_id, text_id)

    def get_saved_text(self, user_id: str, text_id: str):
        with self.connect() as connection:
            row = self.execute(
                connection,
                "SELECT * FROM saved_texts WHERE user_id = ? AND text_id = ?",
                (user_id, text_id),
            ).fetchone()
        return dict(row) if row else None

    def update_saved_text(self, user_id: str, text_id: str, language_key: str, title: str, content: str, source_url: str | None, source_note: str | None):
        now = utc_now()
        with self.connect() as connection:
            cursor = self.execute(
                connection,
                """
                UPDATE saved_texts
                SET language_key = ?, title = ?, content = ?, source_url = ?, source_note = ?, updated_at = ?
                WHERE user_id = ? AND text_id = ?
                """,
                (language_key, title, content, source_url, source_note, now, user_id, text_id),
            )
        return self.get_saved_text(user_id, text_id) if cursor.rowcount else None

    def delete_saved_text(self, user_id: str, text_id: str):
        with self.connect() as connection:
            cursor = self.execute(
                connection,
                "DELETE FROM saved_texts WHERE user_id = ? AND text_id = ?",
                (user_id, text_id),
            )
        return cursor.rowcount > 0

    def get_reader_position(self, user_id: str):
        with self.connect() as connection:
            row = self.execute(
                connection,
                "SELECT text_kind, text_reference FROM reader_positions WHERE user_id = ?",
                (user_id,),
            ).fetchone()
        return dict(row) if row else None

    def save_reader_position(self, user_id: str, text_kind: str, text_reference: str):
        with self.connect() as connection:
            self.execute(
                connection,
                """
                INSERT INTO reader_positions (user_id, text_kind, text_reference) VALUES (?, ?, ?)
                ON CONFLICT (user_id) DO UPDATE SET
                    text_kind = excluded.text_kind, text_reference = excluded.text_reference
                """,
                (user_id, text_kind, text_reference),
            )

    def clear_reader_position(self, user_id: str):
        with self.connect() as connection:
            self.execute(connection, "DELETE FROM reader_positions WHERE user_id = ?", (user_id,))

    def export_user(self, user_id: str):
        user = self.get_user(user_id)
        if not user:
            return None
        with self.connect() as connection:
            progress = self.execute(
                connection,
                "SELECT language_key, alphabet_version, letter_key, form_type, completed_at, unlocked_at, last_reviewed_at, review_count FROM lesson_progress WHERE user_id = ? ORDER BY completed_at",
                (user_id,),
            ).fetchall()
            word_progress = self.execute(
                connection,
                """SELECT language_key, corpus_key, normalized_word, completed_at, unlocked_at,
                          last_reviewed_at, review_count FROM word_progress
                   WHERE user_id = ? ORDER BY completed_at""",
                (user_id,),
            ).fetchall()
        return {
            "exported_at": utc_now(),
            "profile": user,
            "progress": [dict(row) for row in progress],
            "word_progress": [dict(row) for row in word_progress],
            "saved_texts": self.list_saved_texts(user_id),
            "reader_position": self.get_reader_position(user_id),
            "learning_sessions": self.learning_history(user_id),
            "account_notifications": self.account_notification_history(user_id),
        }

    @staticmethod
    def _public_user(row):
        keys = row.keys()
        username = row["username"] if "username" in keys else None
        return {
            "user_id": row["user_id"],
            "email": row["email"],
            "display_name": row["display_name"],
            "avatar_url": row["avatar_url"],
            "auto_skip_completed": bool(row["auto_skip_completed"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "last_login_at": row["last_login_at"],
            "username": username if username != row["email"] else None,
            "auth_methods": (["shared"] if str(row["google_subject"]).startswith("shared:") else
                             ["google"] if not str(row["google_subject"]).startswith("local:") else [])
            + (["password"] if username else []),
        }
