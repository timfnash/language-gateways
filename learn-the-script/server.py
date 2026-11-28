#!/usr/bin/env python3
"""Serve Learn the Script, its public corpus API, and private account API."""

import argparse
import base64
import hashlib
import hmac
import json
import lzma
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, unquote, urlencode, urlparse
from urllib.request import Request, urlopen

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from user_store import DuplicateAccountError, UserStore, token_hash
from account_notifications import deliver_account_notifications, notification_config
from human_audio import apply_recordings, load_recordings
from shared_auth import AuthRejected, SharedAuth
from word_morphology import lookup_morphology, normalize_word


PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.join(PROJECT_DIR, "site")
DB_PATH = os.path.join(SITE_DIR, "data", "arabic_frequency.db")
MAX_JSON_BYTES = 100_000
MAX_PASTED_CHARACTERS = 20_000
SESSION_COOKIE = "learn_script_session"
ACTIVITY_COOKIE = "learn_script_visitor"
OAUTH_STATE_COOKIE = "learn_script_oauth_state"
SESSION_DAYS = 30
PASSWORD_MIN_LENGTH = 12
PASSWORD_MAX_LENGTH = 128
USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,29}$")
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PASSWORD_HASHER = PasswordHasher()
DUMMY_PASSWORD_HASH = PASSWORD_HASHER.hash("not-a-real-account-password")
USER_STORE = None
APP_BASE_URL = None
GOOGLE_CLIENT_ID = None
GOOGLE_CLIENT_SECRET = None
SHARED_AUTH = None
SHARED_ACCOUNT_URL = None


def ensure_corpus_database():
    if os.path.isfile(DB_PATH):
        return
    archive_path = DB_PATH + ".xz"
    if not os.path.isfile(archive_path):
        raise FileNotFoundError(f"Corpus database missing: {DB_PATH}")
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(DB_PATH), delete=False) as target:
            temporary_path = target.name
            with lzma.open(archive_path, "rb") as source:
                shutil.copyfileobj(source, target)
        os.replace(temporary_path, DB_PATH)
    finally:
        if temporary_path and os.path.exists(temporary_path):
            os.unlink(temporary_path)


def utc_after(**kwargs):
    return (datetime.now(timezone.utc) + timedelta(**kwargs)).isoformat(timespec="seconds")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def safe_return_to(value: str | None) -> str:
    if value and value.startswith("/") and not value.startswith("//") and "\\" not in value and "\r" not in value and "\n" not in value:
        return value
    return "/"


def log_safe_request_target(value: str) -> str:
    """Remove query parameters so OAuth codes and other private data never reach access logs."""
    parsed = urlparse(value)
    return parsed._replace(query="", fragment="").geturl()


def google_client_config(project_dir: str):
    client_id = os.environ.get("GOOGLE_CLIENT_ID")
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET")
    credential_path = os.environ.get("GOOGLE_OAUTH_CLIENT_FILE") or os.path.join(project_dir, "google-oauth-client.local.json")
    if (client_id and client_secret):
        return client_id, client_secret
    if not os.path.isfile(credential_path):
        return client_id, client_secret
    with open(credential_path, encoding="utf-8") as credential_file:
        payload = json.load(credential_file)
    client = payload.get("web") or {}
    return client.get("client_id"), client.get("client_secret")


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=SITE_DIR, **kwargs)

    def parse_request(self):
        if not super().parse_request():
            return False
        token = os.environ.get("LTS_RELAY_TOKEN")
        if token and not hmac.compare_digest(self.headers.get("X-LTS-Relay", ""), token):
            if not (self.command in {"GET", "HEAD"} and self.path == "/api/languages"):
                self.close_connection = True
                self.send_error(404)
                return False
        return True

    def log_request(self, code="-", size="-"):
        request_line = self.requestline
        if self.path and request_line:
            request_line = request_line.replace(self.path, log_safe_request_target(self.path), 1)
        self.log_message('"%s" %s %s', request_line, str(code), str(size))

    def end_headers(self):
        if not any(header.lower().startswith(b"cache-control:") for header in self._headers_buffer):
            self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https://lh3.googleusercontent.com data:; media-src 'self' https://raw.githubusercontent.com https://archive.org https://*.archive.org; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        if self.request_is_secure():
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        super().end_headers()

    def send_json(self, payload, status=200, headers=()):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def send_empty(self, status=204):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_redirect(self, location, status=303, cookies=()):
        self.send_response(status)
        self.send_header("Location", location)
        for cookie in cookies:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid content length")
        if length <= 0 or length > MAX_JSON_BYTES:
            raise ValueError("Request body is missing or too large")
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ValueError("Request body must be valid JSON") from error
        if not isinstance(payload, dict):
            raise ValueError("Request body must be a JSON object")
        return payload

    def cookies(self):
        parsed = SimpleCookie()
        try:
            parsed.load(self.headers.get("Cookie", ""))
        except Exception:
            return {}
        return {name: morsel.value for name, morsel in parsed.items()}

    def request_is_secure(self):
        return self.headers.get("X-Forwarded-Proto", "").split(",")[0].strip() == "https" or str(APP_BASE_URL).startswith("https://")

    def cookie_header(self, name, value, *, max_age=None, http_only=True):
        parts = [f"{name}={value}", "Path=/", "SameSite=Lax"]
        if max_age is not None:
            parts.append(f"Max-Age={int(max_age)}")
        if http_only:
            parts.append("HttpOnly")
        if self.request_is_secure():
            parts.append("Secure")
        return "; ".join(parts)

    def current_user(self):
        token = self.cookies().get(SESSION_COOKIE, "")
        return USER_STORE.session_user(token) if USER_STORE else None

    def require_user(self):
        user = self.current_user()
        if not user:
            self.send_json({"error": "Sign in to continue."}, 401)
            return None
        return user

    def require_csrf(self, user):
        supplied = self.headers.get("X-CSRF-Token", "")
        if supplied and hmac.compare_digest(supplied, user["csrf_token"]):
            return True
        self.send_json({"error": "Your session could not be verified. Refresh and try again."}, 403)
        return False

    def require_same_origin(self):
        origin = self.headers.get("Origin", "").rstrip("/")
        if origin and hmac.compare_digest(origin, str(APP_BASE_URL).rstrip("/")):
            return True
        self.send_json({"error": "This sign-in request could not be verified. Refresh and try again."}, 403)
        return False

    def activity_bootstrap(self):
        token = self.cookies().get(ACTIVITY_COOKIE, "")
        headers = []
        if not self.current_user() and not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
            token = secrets.token_urlsafe(32)
            headers.append(("Set-Cookie", self.cookie_header(ACTIVITY_COOKIE, token, max_age=30 * 86400)))
        self.send_json({"server_time_ms": round(datetime.now(timezone.utc).timestamp() * 1000)}, headers=headers)

    def receive_activity(self):
        if not self.require_same_origin():
            return
        user = self.current_user()
        auth_token = self.cookies().get(SESSION_COOKIE, "")
        if user:
            if not self.require_csrf(user):
                return
            owner_key = token_hash("activity-auth:" + auth_token)
            user_id, anonymous_id = user["user_id"], None
        else:
            if auth_token or self.headers.get("X-CSRF-Token"):
                self.send_json({"error": "Refresh your sign-in session."}, 401)
                return
            visitor = self.cookies().get(ACTIVITY_COOKIE, "")
            if not re.fullmatch(r"[A-Za-z0-9_-]{43}", visitor):
                self.send_json({"error": "Initialize activity first."}, 409)
                return
            owner_key = token_hash("activity-guest:" + visitor)
            user_id, anonymous_id = None, token_hash("visitor:" + visitor)
        try:
            result = USER_STORE.record_activity(owner_key, user_id, anonymous_id, self.read_json())
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return
        self.send_json(result)

    def end_previous_learning_identity(self):
        token = self.cookies().get(SESSION_COOKIE, "")
        visitor = self.cookies().get(ACTIVITY_COOKIE, "")
        if token:
            USER_STORE.end_learning_session(token_hash("activity-auth:" + token), "sign_in")
        if visitor:
            USER_STORE.end_learning_session(token_hash("activity-guest:" + visitor), "sign_in")

    def client_ip(self):
        if os.environ.get("LTS_RELAY_TOKEN"):
            return self.headers.get("X-LTS-Client-IP", "").strip() or self.client_address[0]
        forwarded = self.headers.get("X-Forwarded-For", "").split(",", 1)[0].strip()
        return forwarded or self.client_address[0]

    def auth_attempt_keys(self, identifier: str):
        normalized = identifier.strip().lower()
        return [
            "identifier:" + token_hash(normalized),
            "ip:" + token_hash(self.client_ip()),
        ]

    def send_session(self, user, status=200):
        self.end_previous_learning_identity()
        old_token = self.cookies().get(SESSION_COOKIE, "")
        if old_token:
            USER_STORE.delete_session(old_token)
        session_token = secrets.token_urlsafe(48)
        csrf_token = secrets.token_urlsafe(32)
        USER_STORE.create_session(session_token, user["user_id"], csrf_token, utc_after(days=SESSION_DAYS))
        payload = {
            "authenticated": True,
            "google_enabled": bool(SHARED_AUTH or (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)),
            "shared_account_url": SHARED_ACCOUNT_URL,
            "user": user,
            "csrf_token": csrf_token,
        }
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Set-Cookie", self.cookie_header(SESSION_COOKIE, session_token, max_age=SESSION_DAYS * 86400))
        self.send_header("Set-Cookie", self.cookie_header(ACTIVITY_COOKIE, "", max_age=0))
        self.send_header("Set-Cookie", self.cookie_header("learnScriptLessonProgressV1", "", max_age=0))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)

        if parsed.path == "/api/activity":
            self.activity_bootstrap()
            return

        if parsed.path == "/api/me":
            user = self.current_user()
            self.send_json({
                "authenticated": bool(user),
                "google_enabled": bool(SHARED_AUTH or (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)),
                "shared_account_url": SHARED_ACCOUNT_URL,
                "user": {key: value for key, value in user.items() if key != "csrf_token"} if user else None,
                "csrf_token": user.get("csrf_token") if user else None,
            })
            return

        if parsed.path == "/auth/google":
            self.start_google_auth(parsed)
            return

        if parsed.path == "/auth/google/callback":
            self.finish_google_auth(parsed)
            return

        if parsed.path == "/api/progress":
            user = self.require_user()
            if not user:
                return
            query = parse_qs(parsed.query)
            language_key = query.get("language", [""])[0]
            version = self.alphabet_version(language_key)
            if version is None:
                self.send_json({"error": "Unknown language."}, 400)
                return
            rows = USER_STORE.list_progress(user["user_id"], language_key, version)
            intro_rows = [r for r in rows if r["letter_key"] == "__intro_v1__"]
            introduction = {"completed": [int(r["form_type"]) for r in intro_rows if r["form_type"].isdigit()], "done": any(r["form_type"] == "done" for r in intro_rows)}
            self.send_json({"language_key": language_key, "alphabet_version": version, "completed": [r for r in rows if r["letter_key"] != "__intro_v1__"], "introduction": introduction})
            return

        if parsed.path == "/api/word-progress":
            user = self.require_user()
            if not user:
                return
            language_key = parse_qs(parsed.query).get("language", [""])[0]
            if self.alphabet_version(language_key) is None:
                self.send_json({"error": "Unknown language."}, 400)
                return
            self.send_json({"language_key": language_key, "completed": USER_STORE.list_word_progress(user["user_id"], language_key)})
            return

        if parsed.path == "/api/saved-texts":
            user = self.require_user()
            if not user:
                return
            language_key = parse_qs(parsed.query).get("language", [None])[0]
            self.send_json(USER_STORE.list_saved_texts(user["user_id"], language_key))
            return

        if parsed.path == "/api/reader-position":
            user = self.require_user()
            if not user:
                return
            position = USER_STORE.get_reader_position(user["user_id"])
            text = self.reader_position_text(user["user_id"], position) if position else None
            self.send_json({"currentText": text})
            return

        if parsed.path == "/api/me/export":
            user = self.require_user()
            if not user:
                return
            payload = USER_STORE.export_user(user["user_id"])
            body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", "attachment; filename=learn-the-script-data.json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/languages":
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                rows = connection.execute(
                    """
                    SELECT language.*, alphabet.alphabet_id,
                           alphabet.name AS alphabet_name, alphabet.direction,
                           EXISTS (
                               SELECT 1
                               FROM CORPORA AS corpus
                               JOIN CORPUS_LETTER_STATS AS stats
                                 ON stats.corpus_id = corpus.corpus_id
                               WHERE corpus.language_id = language.language_id
                                 AND corpus.alphabet_id = alphabet.alphabet_id
                                 AND corpus.active = 1
                           ) AS available
                    FROM LANGUAGES AS language
                    JOIN ALPHABETS AS alphabet USING (language_id)
                    ORDER BY language.language_id
                    """
                ).fetchall()
            payload = []
            for row in rows:
                item = dict(row)
                item["active"] = bool(item["active"])
                item["available"] = bool(item["available"])
                payload.append(item)
            self.send_json(payload)
            return

        if parsed.path == "/api/corpora":
            language_key = parse_qs(parsed.query).get("language", [None])[0]
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                rows = connection.execute(
                    """
                    SELECT corpus.*, language.language_key,
                           language.name AS language_name, alphabet.alphabet_key,
                           (SELECT COUNT(*) FROM BOOKS AS book
                            WHERE book.corpus_id = corpus.corpus_id) AS book_count,
                           (SELECT COUNT(*) FROM TEXTS AS text
                            WHERE text.corpus_id = corpus.corpus_id) AS text_count
                    FROM CORPORA AS corpus
                    JOIN LANGUAGES AS language USING (language_id)
                    JOIN ALPHABETS AS alphabet USING (alphabet_id)
                    WHERE (? IS NULL OR language.language_key = ?)
                    ORDER BY corpus.corpus_id
                    """,
                    (language_key, language_key),
                ).fetchall()
            payload = [dict(row) for row in rows]
            user = self.current_user()
            if user and language_key:
                payload.append({
                    "corpus_id": None,
                    "corpus_key": "my_pasted_texts",
                    "corpus_type": "personal",
                    "name": "My pasted texts",
                    "description": "Texts you have saved to your private profile.",
                    "language_key": language_key,
                    "text_count": USER_STORE.saved_text_count(user["user_id"], language_key),
                    "book_count": 0,
                    "article_count": 0,
                    "active": 1,
                })
            self.send_json(payload)
            return

        if parsed.path == "/api/books":
            language_key = parse_qs(parsed.query).get("language", ["arabic"])[0]
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                rows = connection.execute(
                    """
                    SELECT book.book_id, book.book_key, book.title, book.native_title,
                           book.sort_order, book.source_reference, corpus.corpus_id,
                           corpus.corpus_key, corpus.name AS corpus_name,
                           COUNT(text.text_id) AS chapter_count
                    FROM BOOKS AS book
                    JOIN CORPORA AS corpus USING (corpus_id)
                    JOIN LANGUAGES AS language USING (language_id)
                    LEFT JOIN TEXTS AS text USING (book_id)
                    WHERE language.language_key = ? AND corpus.active = 1
                    GROUP BY book.book_id
                    ORDER BY book.sort_order
                    """,
                    (language_key,),
                ).fetchall()
            payload = [dict(row) for row in rows]
            self.send_json(payload)
            return

        if parsed.path == "/api/texts":
            query = parse_qs(parsed.query)
            language_key = query.get("language", ["arabic"])[0]
            book_value = query.get("book_id", [None])[0]
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                if book_value is not None:
                    try:
                        book_id = int(book_value)
                    except ValueError:
                        self.send_json({"error": "book_id must be an integer"}, 400)
                        return
                    rows = connection.execute(
                        """
                        SELECT text.text_id, text.text_key, text.title, text.level,
                               text.content, text.chapter_number, text.source_reference,
                               corpus.corpus_key, language.language_key,
                               book.book_id, book.book_key, book.title AS book_title,
                               book.native_title AS book_native_title
                        FROM TEXTS AS text
                        JOIN CORPORA AS corpus USING (corpus_id)
                        JOIN LANGUAGES AS language USING (language_id)
                        JOIN BOOKS AS book USING (book_id)
                        WHERE text.book_id = ?
                        ORDER BY text.chapter_number
                        """,
                        (book_id,),
                    ).fetchall()
                else:
                    rows = connection.execute(
                        """
                        SELECT text.text_id, text.text_key, text.title, text.level,
                               text.content, text.chapter_number, text.source_reference,
                               corpus.corpus_key, language.language_key
                        FROM TEXTS AS text
                        JOIN CORPORA AS corpus USING (corpus_id)
                        JOIN LANGUAGES AS language USING (language_id)
                        WHERE language.language_key = ? AND text.book_id IS NULL
                        ORDER BY text.text_id
                        """,
                        (language_key,),
                    ).fetchall()
            self.send_json([dict(row) for row in rows])
            return

        if parsed.path == "/api/words":
            query = parse_qs(parsed.query)
            language_key = query.get("language", [None])[0]
            corpus_value = query.get("corpus_id", [None])[0]
            known_supplied = "known_letters" in query
            known = set(filter(None, query.get("known_letters", [""])[0].split(",")))
            word = query.get("word", [None])[0]
            if word is not None and (len(word) > 120 or not normalize_word(word)):
                self.send_json({"error": "Supply one word of at most 120 characters."}, 400)
                return
            word = normalize_word(word) if word is not None else None
            try:
                limit = min(100000, max(1, int(query.get("limit", [100])[0])))
                corpus_id = int(corpus_value) if corpus_value is not None else None
                lemma_id = int(query["lemma_id"][0]) if "lemma_id" in query else None
            except ValueError:
                self.send_json({"error": "corpus_id and limit must be integers"}, 400)
                return
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                if corpus_id is None:
                    row = connection.execute(
                        """SELECT corpus.corpus_id FROM CORPORA AS corpus
                           JOIN LANGUAGES AS language USING (language_id)
                           WHERE language.language_key = ? AND corpus.active = 1
                           ORDER BY corpus.corpus_id LIMIT 1""", (language_key or "arabic",)
                    ).fetchone()
                    corpus_id = row[0] if row else None
                corpus = connection.execute(
                    "SELECT corpus_id, name, total_word_occurrences, distinct_word_count FROM CORPORA WHERE corpus_id = ?",
                    (corpus_id,),
                ).fetchone()
                rows = connection.execute(
                    """SELECT word.word_id, word.normalized_word, word.display_word,
                              word.normalized_transliteration, word.display_transliteration,
                              word.lemma_id, lemma.gloss, lemma.gloss_source,
                              lemma.strong_number, lemma.lemma,
                              lemma.transliteration AS lemma_transliteration,
                              word.letters_json, stats.total_count,
                              stats.pct_of_corpus, stats.rank, stats.verse_count,
                              stats.chapter_count, stats.book_count
                       FROM WORDS AS word JOIN CORPUS_WORD_STATS AS stats USING (word_id)
                       LEFT JOIN LEMMAS AS lemma USING (lemma_id)
                       WHERE stats.corpus_id = ? AND (? IS NULL OR word.normalized_word = ?)
                         AND (? IS NULL OR word.lemma_id = ?)
                       ORDER BY stats.rank LIMIT ?""",
                    (corpus_id, word, word, lemma_id, lemma_id, limit if not known_supplied else 500000),
                ).fetchall() if corpus else []
            words = []
            for row in rows:
                item = dict(row)
                item["letters"] = json.loads(item.pop("letters_json"))
                if known_supplied and not set(item["letters"]).issubset(known):
                    continue
                words.append(item)
                if len(words) >= limit:
                    break
            self.send_json({"corpus": dict(corpus) if corpus else None, "words": words})
            return

        if parsed.path == "/api/morphology":
            query = parse_qs(parsed.query)
            language = query.get("language", [""])[0]
            word = query.get("word", [""])[0]
            strong = query.get("strong", [""])[0]
            if len(word) > 120 or len(strong) > 12 or bool(word) == bool(strong):
                self.send_json({"error": "Supply one word or one Strong’s number."}, 400)
            else:
                self.send_json(lookup_morphology(language, word, strong))
            return

        if parsed.path == "/api/lemmas":
            query = parse_qs(parsed.query)
            language_key = query.get("language", ["arabic"])[0]
            try:
                limit = min(100000, max(1, int(query.get("limit", [1000])[0])))
                lemma_id = int(query["lemma_id"][0]) if "lemma_id" in query else None
            except ValueError:
                self.send_json({"error": "limit must be an integer"}, 400)
                return
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                rows = connection.execute("""
                    SELECT lemma.lemma_id, lemma.lemma, lemma.transliteration, lemma.gloss,
                           lemma.gloss_source, lemma.strong_number,
                           COUNT(DISTINCT word.word_id) AS word_form_count,
                           COALESCE(SUM(stats.total_count), 0) AS total_count,
                           COALESCE(SUM(stats.pct_of_corpus), 0) AS pct_of_corpus
                    FROM LEMMAS AS lemma JOIN LANGUAGES AS language USING(language_id)
                    LEFT JOIN WORDS AS word USING(lemma_id)
                    LEFT JOIN CORPUS_WORD_STATS AS stats USING(word_id)
                    WHERE language.language_key = ? AND (? IS NULL OR lemma.lemma_id = ?)
                    GROUP BY lemma.lemma_id
                    ORDER BY total_count DESC, lemma.lemma
                    LIMIT ?
                """, (language_key, lemma_id, lemma_id, limit)).fetchall()
            self.send_json([dict(row) for row in rows])
            return

        if parsed.path == "/api/verses":
            query = parse_qs(parsed.query)
            try:
                word_id = int(query.get("word_id", [""])[0])
                text_id = int(query["text_id"][0]) if "text_id" in query else None
                limit = min(50, max(1, int(query.get("limit", [10])[0])))
            except ValueError:
                self.send_json({"error": "word_id, text_id, and limit must be integers"}, 400)
                return
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                rows = connection.execute(
                    """SELECT verse.verse_id, verse.verse_number, verse.content,
                              verse.english_translation, verse.translation_source,
                              verse.translation_url, text.text_id, text.chapter_number,
                              book.book_key, book.title AS book_title, book.native_title AS book_native_title,
                              SUM(CASE WHEN verse_word.word_id = ? THEN 1 ELSE 0 END) AS occurrence_count
                       FROM VERSES AS verse JOIN TEXTS AS text USING (text_id)
                       LEFT JOIN BOOKS AS book USING (book_id)
                       JOIN VERSE_WORDS AS verse_word USING (verse_id)
                       WHERE (? IS NULL OR text.text_id = ?)
                       GROUP BY verse.verse_id
                       HAVING occurrence_count > 0
                       ORDER BY book.sort_order, text.chapter_number, verse.sort_order LIMIT ?""",
                    (word_id, text_id, text_id, limit),
                ).fetchall()
            self.send_json([dict(row) for row in rows])
            return

        if parsed.path == "/api/letters":
            query = parse_qs(parsed.query)
            corpus_value = query.get("corpus_id", [None])[0]
            language_key = query.get("language", ["arabic"])[0]
            with sqlite3.connect(DB_PATH) as connection:
                connection.row_factory = sqlite3.Row
                if corpus_value is not None:
                    try:
                        corpus_id = int(corpus_value)
                    except ValueError:
                        self.send_json({"error": "corpus_id must be an integer"}, 400)
                        return
                    corpus = connection.execute(
                        """
                        SELECT corpus.*, language.language_key, alphabet.direction,
                               (SELECT COUNT(*) FROM BOOKS AS book
                                WHERE book.corpus_id = corpus.corpus_id) AS book_count,
                               (SELECT COUNT(*) FROM TEXTS AS text
                                WHERE text.corpus_id = corpus.corpus_id
                                  AND text.book_id IS NOT NULL) AS chapter_count
                        FROM CORPORA AS corpus
                        JOIN LANGUAGES AS language USING (language_id)
                        JOIN ALPHABETS AS alphabet USING (alphabet_id)
                        WHERE corpus.corpus_id = ?
                        """,
                        (corpus_id,),
                    ).fetchone()
                else:
                    corpus = connection.execute(
                        """
                        SELECT corpus.*, language.language_key, alphabet.direction,
                               (SELECT COUNT(*) FROM BOOKS AS book
                                WHERE book.corpus_id = corpus.corpus_id) AS book_count,
                               (SELECT COUNT(*) FROM TEXTS AS text
                                WHERE text.corpus_id = corpus.corpus_id
                                  AND text.book_id IS NOT NULL) AS chapter_count
                        FROM CORPORA AS corpus
                        JOIN LANGUAGES AS language USING (language_id)
                        JOIN ALPHABETS AS alphabet USING (alphabet_id)
                        WHERE language.language_key = ? AND corpus.active = 1
                        ORDER BY corpus.corpus_id
                        LIMIT 1
                        """,
                        (language_key,),
                    ).fetchone()
                if not corpus:
                    self.send_json({"error": "corpus not found"}, 404)
                    return
                corpus_id = corpus["corpus_id"]

                rows = connection.execute(
                    """
                    SELECT letter.*, stats.total_count, stats.pct_of_corpus,
                           stats.rank, stats.cumulative_pct,
                           joining.joining_type, joining.joins_to_previous,
                           joining.joins_to_next
                    FROM LETTERS AS letter
                    JOIN CORPUS_LETTER_STATS AS stats
                      ON stats.letter_id = letter.letter_id
                    LEFT JOIN LETTER_JOINING_PROPERTIES AS joining
                      ON joining.letter_id = letter.letter_id
                    WHERE stats.corpus_id = ?
                    ORDER BY stats.rank
                    """,
                    (corpus_id,),
                ).fetchall()
                forms = connection.execute(
                    """
                    SELECT form.letter_id, form.form_type, form.display_char,
                           form.is_canonical, form.sort_order, stats.count,
                           stats.pct_of_corpus
                    FROM LETTER_FORMS AS form
                    LEFT JOIN CORPUS_LETTER_FORM_STATS AS stats
                      ON stats.letter_form_id = form.letter_form_id
                     AND stats.corpus_id = ?
                    JOIN LETTERS AS letter ON letter.letter_id = form.letter_id
                    WHERE letter.alphabet_id = ?
                      AND (? != 'hebrew' OR stats.count > 0)
                    ORDER BY form.letter_id, form.sort_order
                    """,
                    (corpus_id, corpus["alphabet_id"], language_key),
                ).fetchall()

            forms_by_letter = {}
            for row in forms:
                forms_by_letter.setdefault(row["letter_id"], {})[row["form_type"]] = {
                    "display_char": row["display_char"],
                    "is_canonical": bool(row["is_canonical"]),
                    "sort_order": row["sort_order"],
                    "count": row["count"],
                    "pct_of_corpus": row["pct_of_corpus"],
                }
            letters = []
            recordings = load_recordings()
            for row in rows:
                item = dict(row)
                item["letter"] = item["canonical_char"]
                item["connects_forward"] = bool(item["joins_to_next"])
                item["joins_to_previous"] = bool(item["joins_to_previous"])
                item["joins_to_next"] = bool(item["joins_to_next"])
                item["sound_variants"] = json.loads(item["sound_variants"])
                apply_recordings(item, recordings)
                item["forms"] = forms_by_letter.get(item["letter_id"], {})
                item["form_stats"] = {
                    form_type: {
                        "count": details["count"],
                        "pct_of_corpus": details["pct_of_corpus"],
                    }
                    for form_type, details in item["forms"].items()
                }
                for form_type, details in item["forms"].items():
                    item[form_type] = details["display_char"]
                letters.append(item)
            self.send_json({"corpus": dict(corpus), "letters": letters})
            return

        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/activity":
            self.receive_activity()
            return
        if parsed.path == "/api/auth/register":
            self.register_password_user()
            return

        if parsed.path == "/api/auth/login":
            self.login_password_user()
            return

        if parsed.path == "/api/logout":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            token = self.cookies().get(SESSION_COOKIE, "")
            USER_STORE.end_learning_session(token_hash("activity-auth:" + token), "logout")
            USER_STORE.delete_session(token)
            self.send_response(204)
            self.send_header("Set-Cookie", self.cookie_header(SESSION_COOKIE, "", max_age=0))
            self.send_header("Set-Cookie", self.cookie_header("learnScriptLessonProgressV1", "", max_age=0))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if parsed.path == "/api/reader-position":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            try:
                payload = self.read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Invalid reader position.")
                kind = payload.get("text_kind")
                reference = payload.get("text_reference")
                if kind is None and reference is None:
                    USER_STORE.clear_reader_position(user["user_id"])
                    self.send_json({"saved": True})
                    return
                if not isinstance(reference, str) or not 0 < len(reference) <= 60 or kind not in ("book", "saved"):
                    raise ValueError("Invalid reader position.")
                position = {"text_kind": kind, "text_reference": reference}
                if self.reader_position_text(user["user_id"], position) is None:
                    raise ValueError("The selected text is unavailable.")
            except (ValueError, TypeError) as error:
                self.send_json({"error": str(error)}, 400)
                return
            USER_STORE.save_reader_position(user["user_id"], kind, reference)
            self.send_json({"saved": True})
            return

        if parsed.path == "/api/introduction-progress":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            try:
                payload = self.read_json()
                language = payload.get("language_key")
                limit = {"hebrew": 11, "greek": 7}.get(language)
                completed = payload.get("completed", [])
                if limit is None or not isinstance(completed, list) or len(completed) > limit or any(type(i) is not int or not 0 <= i < limit for i in completed):
                    raise ValueError("Invalid introduction progress.")
                if payload.get("done") and len(set(completed)) != limit:
                    raise ValueError("Complete all introduction steps first.")
            except (ValueError, TypeError, AttributeError) as error:
                self.send_json({"error": str(error)}, 400)
                return
            for step in set(completed):
                USER_STORE.complete_lesson(user["user_id"], language, self.alphabet_version(language), "__intro_v1__", str(step), record_review=False)
            if payload.get("done") is True:
                USER_STORE.complete_lesson(user["user_id"], language, self.alphabet_version(language), "__intro_v1__", "done", record_review=False)
            self.send_json({"saved": True})
            return

        if parsed.path == "/api/progress":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            try:
                payload = self.read_json()
            except ValueError as error:
                self.send_json({"error": str(error)}, 400)
                return
            validated = self.validate_progress(payload)
            if not validated:
                return
            record = USER_STORE.complete_lesson(user["user_id"], **validated)
            self.send_json({"saved": True, "record": record}, 201)
            return

        if parsed.path == "/api/word-progress":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            try:
                payload = self.read_json()
                language_key = str(payload.get("language_key", ""))
                corpus_key = str(payload.get("corpus_key", ""))
                normalized = str(payload.get("normalized_word", ""))
                with sqlite3.connect(DB_PATH) as connection:
                    valid = connection.execute(
                        """SELECT 1 FROM WORDS AS word JOIN LANGUAGES AS language USING (language_id)
                           JOIN CORPUS_WORD_STATS AS stats USING(word_id)
                           JOIN CORPORA AS corpus USING(corpus_id)
                           WHERE language.language_key = ? AND corpus.corpus_key = ?
                             AND word.normalized_word = ?""",
                        (language_key, corpus_key, normalized),
                    ).fetchone()
                if not valid:
                    self.send_json({"error": "Unknown language, corpus, or word."}, 400)
                    return
            except ValueError as error:
                self.send_json({"error": str(error)}, 400)
                return
            record = USER_STORE.complete_word(user["user_id"], language_key, corpus_key, normalized)
            self.send_json({"saved": True, "record": record}, 201)
            return

        if parsed.path == "/api/saved-texts":
            user = self.require_user()
            if not user or not self.require_csrf(user):
                return
            try:
                payload = self.validate_saved_text(self.read_json())
            except ValueError as error:
                self.send_json({"error": str(error)}, 400)
                return
            item = USER_STORE.create_saved_text(user["user_id"], **payload)
            self.send_json(self.saved_text_api(item), 201)
            return

        self.send_json({"error": "Not found."}, 404)

    def register_password_user(self):
        if not self.require_same_origin():
            return
        if self.current_user():
            self.send_json({"error": "Sign out before creating another account."}, 409)
            return
        try:
            payload = self.read_json()
            email = str(payload.get("email", "")).strip().lower()
            password = str(payload.get("password", ""))
            if len(email) > 254 or not EMAIL_PATTERN.fullmatch(email):
                raise ValueError("Enter a valid email address.")
            if len(password) < PASSWORD_MIN_LENGTH or len(password) > PASSWORD_MAX_LENGTH:
                raise ValueError(f"Password must be {PASSWORD_MIN_LENGTH}–{PASSWORD_MAX_LENGTH} characters.")
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return

        attempt_keys = ["register:" + token_hash(self.client_ip())]
        if not USER_STORE.auth_allowed(attempt_keys):
            self.send_auth_throttled()
            return
        if SHARED_AUTH:
            USER_STORE.record_auth_failure(attempt_keys, limit=5)
            try:
                SHARED_AUTH.request("/signup", {"email": email, "password": password})
            except AuthRejected as error:
                self.send_json({"error": "Account creation could not be completed. Try signing in if you already have an account."},
                               429 if error.status == 429 else 400)
                return
            except (URLError, TimeoutError, ValueError):
                self.send_json({"error": "The shared sign-in service is temporarily unavailable."}, 503)
                return
            self.send_json({"confirmation_required": True}, 202)
            return
        try:
            password_hash = PASSWORD_HASHER.hash(password)
            user = USER_STORE.create_password_user(None, email, email.split("@", 1)[0], password_hash)
        except DuplicateAccountError as error:
            USER_STORE.record_auth_failure(attempt_keys, limit=5)
            self.send_json({"error": str(error)}, 409)
            return
        USER_STORE.record_auth_failure(attempt_keys, limit=5)
        self.import_progress_cookie(user["user_id"])
        self.send_session(user, 201)

    def login_password_user(self):
        if not self.require_same_origin():
            return
        if self.current_user():
            self.send_json({"error": "You are already signed in."}, 409)
            return
        try:
            payload = self.read_json()
            identifier = str(payload.get("identifier", "")).strip().lower()
            password = str(payload.get("password", ""))
            if not identifier or len(identifier) > 254 or not password or len(password) > PASSWORD_MAX_LENGTH:
                raise ValueError("Enter your email and password.")
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return

        attempt_keys = self.auth_attempt_keys(identifier)
        if not USER_STORE.auth_allowed(attempt_keys):
            self.send_auth_throttled()
            return
        if SHARED_AUTH:
            self.login_shared_password(identifier, password, attempt_keys)
            return
        identity = USER_STORE.password_identity(identifier)
        password_hash = identity["password_hash"] if identity else DUMMY_PASSWORD_HASH
        try:
            verified = PASSWORD_HASHER.verify(password_hash, password)
        except (VerificationError, InvalidHashError):
            verified = False
        if not identity or not verified:
            USER_STORE.record_auth_failure(attempt_keys)
            self.send_json({"error": "The email or password is incorrect."}, 401)
            return

        replacement_hash = PASSWORD_HASHER.hash(password) if PASSWORD_HASHER.check_needs_rehash(password_hash) else None
        USER_STORE.record_password_login(identity["user_id"], replacement_hash)
        USER_STORE.clear_auth_attempts(attempt_keys)
        user = USER_STORE.get_user(identity["user_id"])
        self.import_progress_cookie(user["user_id"])
        self.send_session(user)

    def shared_profile(self, response):
        account = response["user"]
        if not account.get("email_confirmed_at") or not account.get("email"):
            raise ValueError("A confirmed email is required")
        email = account["email"].strip().lower()
        metadata = account.get("user_metadata") or {}
        name = metadata.get("full_name") or metadata.get("name")
        return USER_STORE.shared_user(account["id"], email, name if isinstance(name, str) else email.split("@", 1)[0])

    def login_shared_password(self, identifier, password, attempt_keys):
        try:
            email = USER_STORE.shared_login_email(identifier)
            if not email:
                raise AuthRejected(400, "invalid_credentials")
            response = SHARED_AUTH.request("/token?grant_type=password", {"email": email, "password": password})
            user = self.shared_profile(response)
        except AuthRejected as error:
            USER_STORE.record_auth_failure(attempt_keys)
            if error.status == 429:
                self.send_auth_throttled()
                return
            message = ("Confirm your email to sign in." if error.code == "email_not_confirmed"
                       else "The email or password is incorrect.")
            self.send_json({"error": message}, 401)
            return
        except DuplicateAccountError:
            self.send_json({"error": "Your existing Learn the Script profile still needs to be linked."}, 409)
            return
        except (URLError, TimeoutError, KeyError, ValueError):
            self.send_json({"error": "The shared sign-in service could not complete sign-in."}, 503)
            return
        USER_STORE.clear_auth_attempts(attempt_keys)
        self.import_progress_cookie(user["user_id"])
        self.send_session(user)

    def send_auth_throttled(self):
        body = json.dumps({"error": "Too many attempts. Wait 15 minutes and try again."}).encode("utf-8")
        self.send_response(429)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Retry-After", "900")
        self.end_headers()
        self.wfile.write(body)

    def do_PATCH(self):
        parsed = urlparse(self.path)
        user = self.require_user()
        if not user or not self.require_csrf(user):
            return
        try:
            raw = self.read_json()
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return

        if parsed.path == "/api/me":
            display_name = str(raw.get("display_name", "")).strip()
            auto_skip = raw.get("auto_skip_completed")
            if not display_name or len(display_name) > 100 or not isinstance(auto_skip, bool):
                self.send_json({"error": "Enter a display name of 1–100 characters and a valid auto-skip preference."}, 400)
                return
            updated = USER_STORE.update_user(user["user_id"], display_name, auto_skip)
            self.send_json(updated)
            return

        prefix = "/api/saved-texts/"
        if parsed.path.startswith(prefix):
            text_id = parsed.path.removeprefix(prefix)
            try:
                payload = self.validate_saved_text(raw)
            except ValueError as error:
                self.send_json({"error": str(error)}, 400)
                return
            item = USER_STORE.update_saved_text(user["user_id"], text_id, **payload)
            if not item:
                self.send_json({"error": "Saved text not found."}, 404)
                return
            self.send_json(self.saved_text_api(item))
            return
        self.send_json({"error": "Not found."}, 404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        user = self.require_user()
        if not user or not self.require_csrf(user):
            return
        if parsed.path == "/api/me":
            USER_STORE.delete_user(user["user_id"])
            self.send_response(204)
            self.send_header("Set-Cookie", self.cookie_header(SESSION_COOKIE, "", max_age=0))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        prefix = "/api/saved-texts/"
        if parsed.path.startswith(prefix):
            deleted = USER_STORE.delete_saved_text(user["user_id"], parsed.path.removeprefix(prefix))
            if not deleted:
                self.send_json({"error": "Saved text not found."}, 404)
                return
            self.send_empty()
            return
        self.send_json({"error": "Not found."}, 404)

    def start_google_auth(self, parsed):
        if not SHARED_AUTH and (not GOOGLE_CLIENT_ID or not GOOGLE_CLIENT_SECRET):
            self.send_json({"error": "Google sign-in has not been configured yet."}, 503)
            return
        query = parse_qs(parsed.query)
        return_to = safe_return_to(query.get("return_to", ["/"])[0])
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(64)
        challenge = b64url(hashlib.sha256(verifier.encode("ascii")).digest())
        USER_STORE.create_oauth_state(state, verifier, nonce, return_to, utc_after(minutes=10))
        redirect_uri = f"{APP_BASE_URL}/auth/google/callback"
        if SHARED_AUTH:
            self.send_redirect(SHARED_AUTH.authorize(redirect_uri, challenge), 302,
                               (self.cookie_header(OAUTH_STATE_COOKIE, state, max_age=600),))
            return
        authorize_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
            "client_id": GOOGLE_CLIENT_ID,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        })
        cookie = self.cookie_header(OAUTH_STATE_COOKIE, state, max_age=600)
        self.send_redirect(authorize_url, 302, (cookie,))

    def finish_google_auth(self, parsed):
        query = parse_qs(parsed.query)
        state = query.get("state", [""])[0]
        code = query.get("code", [""])[0]
        error = query.get("error", [""])[0]
        cookie_state = self.cookies().get(OAUTH_STATE_COOKIE, "")
        if error:
            self.send_redirect("/?auth=cancelled")
            return
        if SHARED_AUTH:
            transaction = USER_STORE.consume_oauth_state(cookie_state) if cookie_state and code else None
            if not transaction:
                self.send_json({"error": "Google sign-in expired. Please try again."}, 400)
                return
            try:
                user = self.shared_profile(SHARED_AUTH.exchange(code, transaction["code_verifier"]))
            except DuplicateAccountError:
                self.send_json({"error": "Your existing Learn the Script profile still needs to be linked."}, 409)
                return
            except (AuthRejected, URLError, TimeoutError, KeyError, ValueError):
                self.send_json({"error": "Google sign-in could not be completed. Please try again."}, 502)
                return
            self.finish_oauth_session(user, transaction["return_to"])
            return
        if not state or not code or not cookie_state or not hmac.compare_digest(state, cookie_state):
            self.send_json({"error": "Google sign-in state could not be verified."}, 400)
            return
        transaction = USER_STORE.consume_oauth_state(state)
        if not transaction:
            self.send_json({"error": "Google sign-in expired. Please try again."}, 400)
            return
        try:
            token_payload = urlencode({
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "code": code,
                "code_verifier": transaction["code_verifier"],
                "grant_type": "authorization_code",
                "redirect_uri": f"{APP_BASE_URL}/auth/google/callback",
            }).encode("utf-8")
            request = Request("https://oauth2.googleapis.com/token", data=token_payload, method="POST")
            request.add_header("Content-Type", "application/x-www-form-urlencoded")
            with urlopen(request, timeout=15) as response:
                tokens = json.loads(response.read().decode("utf-8"))

            from google.auth.transport.requests import Request as GoogleRequest
            from google.oauth2 import id_token

            claims = id_token.verify_oauth2_token(tokens["id_token"], GoogleRequest(), GOOGLE_CLIENT_ID, clock_skew_in_seconds=10)
            if not hmac.compare_digest(str(claims.get("nonce", "")), transaction["nonce"]):
                raise ValueError("Google nonce did not match")
            if not claims.get("email") or not claims.get("email_verified"):
                raise ValueError("Google account email is not verified")
        except (HTTPError, URLError, KeyError, ValueError) as error:
            self.log_error("Google authentication failed: %s", error)
            self.send_json({"error": "Google sign-in could not be completed. Please try again."}, 502)
            return

        try:
            user = USER_STORE.upsert_google_user(
                str(claims["sub"]),
                str(claims["email"]),
                str(claims.get("name") or claims["email"].split("@", 1)[0]),
                str(claims.get("picture") or "") or None,
            )
        except DuplicateAccountError:
            self.send_json({"error": "An account already uses this email address. Sign in with its email and password instead."}, 409)
            return
        self.finish_oauth_session(user, transaction["return_to"])

    def finish_oauth_session(self, user, return_to):
        self.import_progress_cookie(user["user_id"])
        self.end_previous_learning_identity()
        old_token = self.cookies().get(SESSION_COOKIE, "")
        if old_token:
            USER_STORE.delete_session(old_token)
        session_token = secrets.token_urlsafe(48)
        csrf_token = secrets.token_urlsafe(32)
        USER_STORE.create_session(session_token, user["user_id"], csrf_token, utc_after(days=SESSION_DAYS))
        cookies = (
            self.cookie_header(SESSION_COOKIE, session_token, max_age=SESSION_DAYS * 86400),
            self.cookie_header(OAUTH_STATE_COOKIE, "", max_age=0),
            self.cookie_header(ACTIVITY_COOKIE, "", max_age=0),
            self.cookie_header("learnScriptLessonProgressV1", "", max_age=0),
        )
        self.send_redirect(return_to, cookies=cookies)

    def import_progress_cookie(self, user_id):
        raw = unquote(self.cookies().get("learnScriptLessonProgressV1", ""))
        if not raw:
            return
        try:
            progress = json.loads(raw)
        except (TypeError, json.JSONDecodeError):
            return
        if (not isinstance(progress, dict) or progress.get("version") != 2
                or progress.get("owner") != "guest" or not isinstance(progress.get("byLanguage"), dict)):
            return
        rows = []
        with sqlite3.connect(DB_PATH) as connection:
            connection.row_factory = sqlite3.Row
            for language_key, keys in progress["byLanguage"].items():
                if not isinstance(keys, list):
                    continue
                for key in keys[:500]:
                    prefix, separator, form_type = str(key).rpartition(":")
                    if not separator:
                        continue
                    lookup = "letter.letter_id = ?" if prefix.isdigit() else "letter.letter_key = ?"
                    value = int(prefix) if prefix.isdigit() else prefix
                    row = connection.execute(
                        f"""
                        SELECT language.language_key, alphabet.version AS alphabet_version,
                               letter.letter_key, form.form_type
                        FROM LETTERS AS letter
                        JOIN ALPHABETS AS alphabet USING (alphabet_id)
                        JOIN LANGUAGES AS language USING (language_id)
                        JOIN LETTER_FORMS AS form USING (letter_id)
                        WHERE language.language_key = ? AND {lookup} AND form.form_type = ?
                        """,
                        (language_key, value, form_type),
                    ).fetchone()
                    if row:
                        rows.append(dict(row))
        USER_STORE.add_progress_rows(user_id, rows)

    def alphabet_version(self, language_key):
        with sqlite3.connect(DB_PATH) as connection:
            row = connection.execute(
                "SELECT alphabet.version FROM ALPHABETS AS alphabet JOIN LANGUAGES AS language USING (language_id) WHERE language.language_key = ?",
                (language_key,),
            ).fetchone()
        return str(row[0]) if row else None

    def validate_progress(self, payload):
        language_key = str(payload.get("language_key", ""))
        letter_key = str(payload.get("letter_key", ""))
        form_type = str(payload.get("form_type", ""))
        with sqlite3.connect(DB_PATH) as connection:
            row = connection.execute(
                """
                SELECT alphabet.version
                FROM LETTERS AS letter
                JOIN LETTER_FORMS AS form USING (letter_id)
                JOIN ALPHABETS AS alphabet ON alphabet.alphabet_id = letter.alphabet_id
                JOIN LANGUAGES AS language USING (language_id)
                WHERE language.language_key = ? AND letter.letter_key = ? AND form.form_type = ?
                """,
                (language_key, letter_key, form_type),
            ).fetchone()
        if not row:
            self.send_json({"error": "Unknown language, letter, or form."}, 400)
            return None
        return {
            "language_key": language_key,
            "alphabet_version": str(row[0]),
            "letter_key": letter_key,
            "form_type": form_type,
        }

    def reader_position_text(self, user_id, position):
        reference = position["text_reference"]
        if position["text_kind"] == "saved":
            item = USER_STORE.get_saved_text(user_id, reference)
            if not item:
                return None
            return {
                "text": item["content"],
                "title": item["title"],
                "languageKey": item["language_key"],
                "sourceType": "pasted",
                "sourceLabel": "My pasted texts",
                "savedTextId": item["text_id"],
                "sourceUrl": item["source_url"],
                "sourceNote": item["source_note"],
            }

        if position["text_kind"] != "book" or not reference.isascii() or not reference.isdigit() or len(reference) > 15:
            return None
        with sqlite3.connect(DB_PATH) as connection:
            connection.row_factory = sqlite3.Row
            row = connection.execute(
                """
                SELECT text.content, text.text_id, text.chapter_number, text.source_reference,
                       book.book_id, book.title AS book_title, language.language_key
                FROM TEXTS AS text
                JOIN BOOKS AS book USING (book_id)
                JOIN CORPORA AS corpus ON text.corpus_id = corpus.corpus_id
                JOIN LANGUAGES AS language ON corpus.language_id = language.language_id
                WHERE text.text_id = ? AND corpus.active = 1
                """,
                (int(reference),),
            ).fetchone()
        if not row:
            return None
        return {
            "text": row["content"],
            "textId": row["text_id"],
            "title": f"{row['book_title']} · Chapter {row['chapter_number']}",
            "languageKey": row["language_key"],
            "sourceType": "book",
            "bookId": row["book_id"],
            "sourceLabel": row["book_title"],
            "bookTitle": row["book_title"],
            "chapterNumber": row["chapter_number"],
            "sourceReference": row["source_reference"],
        }

    def validate_saved_text(self, payload):
        language_key = str(payload.get("language_key", "")).strip()
        title = str(payload.get("title", "")).strip()
        content = str(payload.get("content", "")).strip()
        source_url = str(payload.get("source_url", "")).strip() or None
        source_note = str(payload.get("source_note", "")).strip() or None
        if not language_key or self.alphabet_version(language_key) is None:
            raise ValueError("Choose a valid language.")
        if not title or len(title) > 120:
            raise ValueError("Enter a title of 1–120 characters.")
        if not content or len(content) > MAX_PASTED_CHARACTERS:
            raise ValueError(f"Text must contain 1–{MAX_PASTED_CHARACTERS:,} characters.")
        if not source_url and not source_note:
            raise ValueError("Add a source URL or source note before saving.")
        if source_url:
            parsed = urlparse(source_url)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc or len(source_url) > 2_000:
                raise ValueError("Source URL must be a valid http:// or https:// address.")
        if source_note and len(source_note) > 1_000:
            raise ValueError("Source note must be 1,000 characters or fewer.")
        return {
            "language_key": language_key,
            "title": title,
            "content": content,
            "source_url": source_url,
            "source_note": source_note,
        }

    @staticmethod
    def saved_text_api(item):
        return {
            "text_id": item["text_id"],
            "language_key": item["language_key"],
            "title": item["title"],
            "content": item["content"],
            "source_url": item.get("source_url"),
            "source_note": item.get("source_note"),
            "created_at": item["created_at"],
            "updated_at": item["updated_at"],
            "text_key": f"user:{item['text_id']}",
            "corpus_key": "my_pasted_texts",
            "source_reference": item.get("source_url") or item.get("source_note"),
            "source_type": "saved",
        }


def main():
    global USER_STORE, APP_BASE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SHARED_AUTH, SHARED_ACCOUNT_URL
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    parser.add_argument("--host", default="", help="Interface to bind, for example 127.0.0.1 for local testing")
    args = parser.parse_args()
    ensure_corpus_database()
    APP_BASE_URL = os.environ.get("APP_BASE_URL", f"http://localhost:{args.port}").rstrip("/")
    GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET = google_client_config(PROJECT_DIR)
    shared_url = os.environ.get("SHARED_AUTH_URL")
    shared_key = os.environ.get("SHARED_AUTH_PUBLIC_KEY")
    SHARED_ACCOUNT_URL = os.environ.get("SHARED_ACCOUNT_URL")
    if any((shared_url, shared_key, SHARED_ACCOUNT_URL)):
        if not all((shared_url, shared_key, SHARED_ACCOUNT_URL)):
            raise RuntimeError("Set all three SHARED_AUTH_URL, SHARED_AUTH_PUBLIC_KEY and SHARED_ACCOUNT_URL")
        SHARED_AUTH = SharedAuth(shared_url, shared_key)
    is_railway = bool(os.environ.get("RAILWAY_ENVIRONMENT_ID"))
    is_local_url = APP_BASE_URL.startswith(("http://localhost", "http://127.0.0.1"))
    if (is_railway or not is_local_url) and not os.environ.get("DATABASE_URL"):
        raise RuntimeError("DATABASE_URL is required outside local development so account data is durable")
    USER_STORE = UserStore(project_dir=PROJECT_DIR)
    if os.environ.get("LTS_DATABASE_PREPROVISIONED") != "true":
        USER_STORE.initialize()
    USER_STORE.cleanup_expired()
    USER_STORE.cleanup_activity()
    maintenance_stop = threading.Event()

    def maintain_activity():
        while not maintenance_stop.wait(60):
            try:
                USER_STORE.cleanup_activity()
            except Exception as error:
                print(f"Activity maintenance failed: {type(error).__name__}")

    maintenance = threading.Thread(target=maintain_activity, daemon=True)
    maintenance.start()
    mail_config = notification_config()

    def deliver_notifications():
        while not maintenance_stop.is_set():
            try:
                deliver_account_notifications(USER_STORE, mail_config)
            except Exception as error:
                print(f"Account notification worker failed: {type(error).__name__}")
            if maintenance_stop.wait(15):
                break

    mail_worker = None
    if mail_config:
        mail_worker = threading.Thread(target=deliver_notifications, daemon=True)
        mail_worker.start()
    server = ThreadingHTTPServer((args.host, args.port), AppHandler)
    print(f"Learn the Script: http://localhost:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped")
    finally:
        maintenance_stop.set()
        maintenance.join(timeout=2)
        if mail_worker:
            mail_worker.join(timeout=2)
        server.server_close()


if __name__ == "__main__":
    main()
