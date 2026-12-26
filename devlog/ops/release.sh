#!/usr/bin/env bash
set -euo pipefail
# Upgrade an existing healthy Deployment. Require an explicit cluster and namespace.
: "${KUBE_CONTEXT:?Specify KUBE_CONTEXT}" "${NAMESPACE:?Specify NAMESPACE}" "${1:?Expected immutable web image digest}"
[[ $1 =~ ^[^[:space:]]+@sha256:[a-f0-9]{64}$ ]] || { echo "Expected an image digest" >&2; exit 2; }
k=(kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE")
"${k[@]}" rollout status deployment/devlog --timeout=30s
previous=$("${k[@]}" get deployment/devlog -o 'jsonpath={.metadata.annotations.deployment\.kubernetes\.io/revision}')
[[ "$previous" =~ ^[0-9]+$ ]]
"${k[@]}" set image deployment/devlog "web=$1"
if ! "${k[@]}" rollout status deployment/devlog --timeout=210s; then
  current=$("${k[@]}" get deployment/devlog -o 'jsonpath={.spec.template.spec.containers[0].image}')
  [[ "$current" == "$1" ]] || { echo "Superseded deployment, skipping rollback" >&2; exit 1; }
  "${k[@]}" rollout undo deployment/devlog --to-revision="$previous"
  "${k[@]}" rollout status deployment/devlog --timeout=210s
  exit 1
fi
