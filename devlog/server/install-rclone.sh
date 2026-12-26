#!/usr/bin/env bash
# Render runs the postinstall hook on Linux. Pin the executable before allowing it access to OAuth.
set -euo pipefail
cd "$(dirname "$0")"
name=rclone-v1.73.4-linux-amd64
archive="$(mktemp -d)"
trap 'rm -f "$archive/rclone.zip" "$archive/rclone" && rmdir "$archive"' EXIT
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --max-time 120 \
  "https://downloads.rclone.org/v1.73.4/$name.zip" -o "$archive/rclone.zip"
echo "abc0e6e0f275a469d94645f7ef92c7c7673eed20b6558acec5ff48b74641213c  $archive/rclone.zip" | sha256sum -c -
unzip -p "$archive/rclone.zip" "$name/rclone" > "$archive/rclone"
mkdir -p bin
install -m 0755 "$archive/rclone" bin/rclone
bin/rclone version
