#!/bin/bash
# Fly restarts the entire group if a child exits unexpectedly.
set -eu
children=()
shutdown() {
  trap - TERM INT
  kill -TERM "${children[@]}" 2>/dev/null || true
  wait
}
trap 'shutdown; exit 0' TERM INT
(
  cd /app
  unset AUTH_CODE_SECRET DATABASE_URL BLOB_ACCESS_KEY BLOB_SECRET_KEY ANTHROPIC_API_KEY VOYAGE_API_KEY DEEPGRAM_API_KEY
  exec node server.mjs
) &
children+=("$!")
export EMAIL_API_KEY="$DUCTDELTA_RESEND_API_KEY" EMAIL_FROM="$DUCTDELTA_RESEND_FROM"
unset DUCTDELTA_RESEND_API_KEY DUCTDELTA_RESEND_FROM DUCTDELTA_EMAIL_REPLY_TO
METRICS_ADDR=127.0.0.1:9091 ductdelta-worker &
children+=("$!")
unset EMAIL_API_KEY EMAIL_FROM
ductdelta-server &
children+=("$!")
unset AUTH_CODE_SECRET DATABASE_URL BLOB_ACCESS_KEY BLOB_SECRET_KEY
unset ANTHROPIC_API_KEY VOYAGE_API_KEY DEEPGRAM_API_KEY
caddy run --config /etc/caddy/Caddyfile &
children+=("$!")
wait -n || true
shutdown
exit 1
