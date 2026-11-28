#!/bin/sh
set -eu

: "${STAGING_AUTH_URL:?Missing staging Auth URL}"
: "${STAGING_ANON_KEY:?Missing staging public API key}"
case "$STAGING_AUTH_URL" in
  https://*.up.railway.app) ;;
  *) echo "Expected a Railway staging Auth domain" >&2; exit 1 ;;
esac
case "$STAGING_ANON_KEY" in
  *[!a-zA-Z0-9_.-]*) echo "Invalid staging public API key" >&2; exit 1 ;;
esac

printf 'export const SUPABASE_URL = "%s";\nexport const SUPABASE_ANON_KEY = "%s";\n' \
  "$STAGING_AUTH_URL" "$STAGING_ANON_KEY" > /usr/share/nginx/html/assets/config.js
