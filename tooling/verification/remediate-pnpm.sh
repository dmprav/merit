#!/usr/bin/env bash
# Run in a disposable checkout of main. The publisher consumes only the report,
# status and dependency diff; registry failures must never look like a clean audit.
set -euo pipefail

output=${1:?expected a report directory}
mkdir -p "$output"
report=$output/report.md
audit() {
  local result=0
  pnpm audit --json > "$1" || result=$?
  jq -e '(.advisories | type == "object") and (.metadata.vulnerabilities | type == "object")' "$1" >/dev/null
  if [[ $result != 0 ]] && ! jq -e '.advisories | length > 0' "$1" >/dev/null; then
    echo "pnpm audit exited $result without an advisory report" >&2
    return 1
  fi
}
list_findings() {
  jq -r '.advisories[] | "- `\(.module_name)` (\(.severity), \(.github_advisory_id)). " +
    (if .patched_versions then "Patched range: `\(.patched_versions)`." else "No patched release listed." end)' "$1" | LC_ALL=C sort
}

audit "$output/before.json"
if jq -e '.advisories | length == 0' "$output/before.json" >/dev/null; then
  echo 'The pnpm audit found no known vulnerabilities.' > "$report"
  echo clean > "$output/status"
  exit 0
fi
echo 'Initial pnpm audit findings:' > "$report"
echo >> "$report"
list_findings "$output/before.json" >> "$report"

initial_vp=$(pnpm config get catalog --json | jq -r '.["vite-plus"]')
# A nonzero exit is also used for successful partial fixes. Audit the actual result.
fix_result=0
pnpm audit --fix=update --ignore-scripts || fix_result=$?
echo >> "$report"
echo "\`pnpm audit --fix=update --ignore-scripts\` exited $fix_result." >> "$report"
audit "$output/after.json"

# pnpm leaves exact catalog pins alone. For the Vite+ runner, use an explicit
# stable patched release only when all its applicable advisories specify a floor.
vp_pin=$(pnpm config get catalog --json | jq -r '.["vite-plus"]')
target=$(jq -r --arg pin "$vp_pin" '
  [.advisories[] | select(.module_name == "vite-plus" and any(.findings[]; .version == $pin)) | .patched_versions]
  | if length > 0 and all(.[]; type == "string" and test("^>=[0-9]+\\.[0-9]+\\.[0-9]+$")) then
      map(ltrimstr(">=")) | max_by(split(".") | map(tonumber))
    else empty end' "$output/after.json")
status=fixed
if [[ -n "$target" || "$initial_vp" != "$vp_pin" ]]; then
  target=${target:-$vp_pin}
  metadata=$(pnpm view "vite-plus@$target" dependencies --json)
  if core=$(jq -er '.vite | select(test("^npm:@voidzero-dev/vite-plus-core@[0-9]+\\.[0-9]+\\.[0-9]+$"))' <<< "$metadata") &&
    runner=$(jq -er '.vitest | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))' <<< "$metadata"); then
    VITE_PLUS=$target VITE_CORE=$core VITEST=$runner yq -i '
      .catalog."vite-plus" = strenv(VITE_PLUS) |
      .catalog.vite = strenv(VITE_CORE) |
      (.catalog.vitest, .catalog."@vitest/browser-playwright", .catalog."@vitest/coverage-v8") = strenv(VITEST)
    ' pnpm-workspace.yaml
    if ! pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts; then
      echo "Resolving the Vite+ $target toolchain failed. See the install log and the outstanding advisories below." >> "$report"
      list_findings "$output/after.json" >> "$report"
      echo blocked > "$output/status"
      exit 0
    fi
    printf 'Aligned Vite+ %s with `%s` and Vitest %s.\n' "$target" "$core" "$runner" >> "$report"
  else
    echo "Vite+ $target does not declare the expected core alias and exact Vitest version. Review its dependency manifest." >> "$report"
    status=blocked
  fi
fi

if pnpm install --frozen-lockfile --ignore-scripts; then
  echo 'The frozen lockfile installed successfully with lifecycle scripts disabled.' >> "$report"
else
  echo 'The frozen install failed. See the workflow install log.' >> "$report"
  status=blocked
fi
audit "$output/final.json"
if jq -e '.advisories | length > 0' "$output/final.json" >/dev/null; then
  echo >> "$report"
  echo 'Remaining pnpm audit findings:' >> "$report"
  echo >> "$report"
  list_findings "$output/final.json" >> "$report"
  status=blocked
else
  echo 'The final pnpm audit found no known vulnerabilities.' >> "$report"
fi
echo "$status" > "$output/status"
