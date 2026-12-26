#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
test "$DEVLOG_TEMPORARY" = 1
npm --prefix server ci --include=dev --no-fund --no-audit
npm --prefix client ci --include=dev --no-fund --no-audit
VITE_TEMPORARY_WORKSPACE=1 npm --prefix client run build
archive=mongodb-linux-x86_64-debian12-8.0.12.tgz
curl -fsSL --retry 3 "https://fastdl.mongodb.org/linux/$archive" -o "$archive"
echo "6afc35ae5623b302deeaeace63981f685d775d8b1bcd2dbe8d4077f9f21267c8  $archive" | sha256sum --check
mkdir -p server/bin
tar xzf "$archive" -C server/bin --strip-components=2 --wildcards '*/bin/mongod'
rm "$archive"
server/bin/mongod --version
