#!/usr/bin/env bash
# Run Learn the Script locally with a local SQLite user database and email disabled.
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { cp .env.example .env; echo "Created .env from .env.example"; }
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi

set -a; . ./.env; set +a
case "${DATABASE_URL:-sqlite:///}" in
  sqlite:*) ;;
  *) [ "${ALLOW_REMOTE_DB:-}" = "1" ] || { echo "Refusing to use a non-SQLite DATABASE_URL locally. Unset it, or set ALLOW_REMOTE_DB=1 if you really mean it." >&2; exit 1; } ;;
esac
export EMAIL_DELIVERY_DISABLED="${EMAIL_DELIVERY_DISABLED:-true}"

exec .venv/bin/python server.py --port "${PORT:-8010}" "$@"
