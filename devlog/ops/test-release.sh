#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd "$(dirname "$0")" && pwd)
stub=$(mktemp -d)
trap 'rm -f "$stub/kubectl" "$stub/actions" && rmdir "$stub"' EXIT
cat > "$stub/kubectl" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >> "$actions"
case "$*" in
  *get*annotations*) echo 7 ;;
  *get*containers*) echo "$image" ;;
  *status*210s*) if ! grep -q 'rollout undo' "$actions"; then exit "$fail"; fi ;;
esac
MOCK
chmod +x "$stub/kubectl"
export PATH="$stub:$PATH" actions="$stub/actions" KUBE_CONTEXT=test NAMESPACE=test
export image=registry.example.test/devlog@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
fail=0 bash "$script_dir/release.sh" "$image"
if grep -q 'rollout undo' "$actions"; then exit 1; fi
if fail=1 bash "$script_dir/release.sh" "$image"; then exit 1; fi
grep -q 'rollout undo deployment/devlog --to-revision=7' "$actions"
echo 'Rollout and rollback branches passed with mock kubectl'
