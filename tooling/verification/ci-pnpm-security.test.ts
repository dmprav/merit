import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

test.each([
  ["clean", 0, "clean"],
  ["partial", 0, "blocked"],
  ["resolved", 0, "fixed"],
  ["registry error", 1, undefined],
] as const)("daily pnpm audit handles %s", (scenario, exitCode, expectedStatus) => {
  const dir = mkdtempSync(join(tmpdir(), "merit-pnpm-remediation-"));
  const report = join(dir, "report");
  try {
    writeFileSync(
      join(dir, "pnpm"),
      `#!/bin/bash
case "$*" in
  'audit --json')
    if [[ "$SCENARIO" == "registry error" ]]; then echo '{"error":"registry unavailable"}'; exit 1; fi
    if [[ "$SCENARIO" == clean || ( "$SCENARIO" == resolved && -f tried ) ]]; then
      echo '{"advisories":{},"metadata":{"vulnerabilities":{}}}'
    elif [[ "$SCENARIO" == partial ]]; then
      jq -n --argjson fixed "$(test -f tried && echo true || echo false)" '{
        advisories: ({
          vp: {module_name: "vite-plus", findings: [{version: "1.5.1"}], patched_versions: null}
        } + (if $fixed then {} else {other: {module_name: "transitive", patched_versions: ">=1.0.1"}} end)),
        metadata: {vulnerabilities: {high: (if $fixed then 1 else 2 end)}}
      }'
      exit 1
    else
      echo '{"advisories":{"1":{"module_name":"transitive","severity":"high","github_advisory_id":"GHSA-example","patched_versions":">=1.0.1"}},"metadata":{"vulnerabilities":{"high":1}}}'
      exit 1
    fi ;;
  'audit --fix=update --ignore-scripts') touch tried; exit 1 ;;
  'config get catalog --json') echo '{"vite-plus":"1.5.1"}' ;;
  'install --frozen-lockfile --ignore-scripts') exit 0 ;;
  *) exit 99 ;;
esac
`,
      { mode: 0o755 },
    );
    const run = spawnSync(
      "bash",
      [join(REPO_ROOT, "tooling/verification/remediate-pnpm.sh"), report],
      {
        cwd: dir,
        env: { ...process.env, PATH: dir + delimiter + process.env.PATH, SCENARIO: scenario },
      },
    );
    expect(run.status).toBe(exitCode);
    const statusPath = join(report, "status");
    if (expectedStatus === undefined) {
      expect(existsSync(statusPath)).toBe(false);
    } else {
      expect(readFileSync(statusPath, "utf8").trim()).toBe(expectedStatus);
      expect(existsSync(join(dir, "tried"))).toBe(scenario !== "clean");
      if (scenario === "partial") {
        const [before, remaining] = readFileSync(join(report, "report.md"), "utf8").split(
          "Remaining pnpm audit findings:",
        );
        expect(before).toContain("transitive");
        expect(remaining).toContain("vite-plus");
        expect(remaining).not.toContain("transitive");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
