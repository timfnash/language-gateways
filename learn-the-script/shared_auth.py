"""Use the shared Supabase Auth service without exposing its tokens to the LTS browser."""

import json
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


class AuthRejected(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


class SharedAuth:
    def __init__(self, url, public_key):
        parsed = urlsplit(url)
        if (parsed.username or parsed.password or parsed.query or parsed.fragment
                or parsed.path not in ("", "/")
                or not (parsed.scheme == "https" and parsed.hostname
                        or parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"})):
            raise ValueError("SHARED_AUTH_URL must be an HTTPS origin or a local HTTP origin")
        self.url = url.rstrip("/") + "/auth/v1"
        self.public_key = public_key

    def request(self, path, payload):
        request = Request(
            self.url + path,
            data=json.dumps(payload).encode(),
            headers={"apikey": self.public_key, "Content-Type": "application/json"},
        )
        try:
            with urlopen(request, timeout=10) as response:
                return json.load(response)
        except HTTPError as error:
            try:
                code = json.load(error).get("error_code")
            except ValueError:
                code = None
            raise AuthRejected(error.code, code) from None

    def authorize(self, callback, challenge):
        return self.url + "/authorize?" + urlencode({
            "provider": "google", "redirect_to": callback,
            "code_challenge": challenge, "code_challenge_method": "s256",
            "prompt": "select_account",
        })

    def exchange(self, code, verifier):
        return self.request("/token?grant_type=pkce", {"auth_code": code, "code_verifier": verifier})
