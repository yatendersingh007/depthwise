#!/bin/bash
# For OCI Cloud Shell. Always Free Ampere capacity is often "out of host capacity" at creation. This re-runs the
# Resource Manager apply job every few minutes until it succeeds or you stop it (Ctrl-C). Nothing is installed.
# Usage:  retry-apply.sh <stack-ocid> [minutes-between-tries, default 5]
set -uo pipefail
stack=${1:?usage: retry-apply.sh <stack-ocid> [minutes]}
wait_min=${2:-5}
n=0
while true; do
  n=$((n + 1))
  echo "try $n at $(date)"
  job=$(oci resource-manager job create-apply-job --stack-id "$stack" --execution-plan-strategy AUTO_APPROVED \
        --query 'data.id' --raw-output) || { echo "could not start a job"; sleep $((wait_min * 60)); continue; }
  while true; do
    state=$(oci resource-manager job get --job-id "$job" --query 'data."lifecycle-state"' --raw-output)
    case "$state" in
      SUCCEEDED) echo "apply succeeded"; exit 0 ;;
      FAILED|CANCELED) echo "job $state"; oci resource-manager job get-job-logs-content --job-id "$job" 2>/dev/null | tail -n 5; break ;;
    esac
    sleep 20
  done
  echo "waiting $wait_min minutes before the next try"
  sleep $((wait_min * 60))
done
