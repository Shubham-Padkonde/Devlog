#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "${DEVLOG_TEMPORARY:-}" in
  redirect) exit 0 ;; # Pure Node HTTP redirect with no client, database or npm dependencies.
  0) test -n "${MONGO_URI:-}" && test -n "${JWT_SECRET:-}" || {
       echo 'Persistent storage requires MONGO_URI and JWT_SECRET' >&2
       exit 1
     } ;;
  1) test -z "${MONGO_URI:-}${JWT_SECRET:-}${REDIS_URL:-}" || {
       echo 'Refusing disposable storage with production credentials' >&2
       exit 1
     } ;;
  *) echo 'Set DEVLOG_TEMPORARY to 0 (persistent), 1 (disposable) or redirect' >&2; exit 1 ;;
esac
# These are runtime credentials. Never pass them to npm scripts or Vite.
unset MONGO_URI JWT_SECRET DEVLOG_BACKUP_KEY DEVLOG_DRIVE_TOKEN DEVLOG_DRIVE_FOLDER_ID REDIS_URL METRICS_TOKEN OTEL_EXPORTER_OTLP_HEADERS
npm --prefix server ci --include=dev --no-fund --no-audit
npm --prefix client ci --include=dev --no-fund --no-audit
VITE_TEMPORARY_WORKSPACE="$DEVLOG_TEMPORARY" npm --prefix client run build
if [[ "$DEVLOG_TEMPORARY" == 0 ]]; then
  exit 0
fi
archive=mongodb-linux-x86_64-debian12-8.0.12.tgz
curl -fsSL --retry 3 "https://fastdl.mongodb.org/linux/$archive" -o "$archive"
echo "6afc35ae5623b302deeaeace63981f685d775d8b1bcd2dbe8d4077f9f21267c8  $archive" | sha256sum --check
mkdir -p server/bin
tar xzf "$archive" -C server/bin --strip-components=2 --wildcards '*/bin/mongod'
rm "$archive"
server/bin/mongod --version
