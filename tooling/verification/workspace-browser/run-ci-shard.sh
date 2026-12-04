#!/usr/bin/env bash
set -euo pipefail

shard="$1"
: "${MERIT_CI_REPORT_DIR:?Set the report directory under RUNNER_TEMP}"

docker compose up -d --wait --pull never &
services_pid=$!
image_status=0
docker build -t merit-workspace-browser tooling/verification/workspace-browser || image_status=$?
wait "$services_pid"
if ((image_status != 0)); then
  exit "$image_status"
fi

mkdir -p "$RUNNER_TEMP/home"
# Use the runner's pinned Node.js and installed workspace. Host networking keeps Compose on loopback.
node_bin="$(dirname "$(node -p process.execPath)")"
node_root="$(dirname "$node_bin")"
docker run --rm --network host --ipc host --user "$(id -u):$(id -g)" \
  -e CI -e HOME="$RUNNER_TEMP/home" -e TMPDIR="$RUNNER_TEMP" \
  -e MERIT_BROWSER_COVERAGE_REPORT -e MERIT_CI_CROSS_BROWSER -e MERIT_CI_REPORT_DIR \
  -e PATH="$GITHUB_WORKSPACE/node_modules/.bin:$node_bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  -v "$GITHUB_WORKSPACE:$GITHUB_WORKSPACE" -v "$RUNNER_TEMP:$RUNNER_TEMP" \
  -v "$node_root:$node_root:ro" \
  -w "$GITHUB_WORKSPACE" merit-workspace-browser \
  vp run --no-cache @merit/app#test:workspace:all "--shard=$shard"
