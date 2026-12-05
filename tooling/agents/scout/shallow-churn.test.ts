import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vite-plus/test";

import { computeDueRuns } from "./due.ts";
import { createGitPort, SCAN_REF } from "./git.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-05T12:00:00Z");

test("a shallow clone measures the same area churn as the full history for a never-audited run", () => {
  const root = mkdtempSync(join(tmpdir(), "scout-shallow-churn-"));
  try {
    const origin = join(root, "origin");
    mkdirSync(origin);

    const git = (cwd: string, args: readonly string[], date?: Date) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
          ...(date
            ? { GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() }
            : {}),
        },
      }).toString();

    git(origin, ["init", "-q", "-b", "main"]);
    // A month ago: a large area that has not changed since.
    mkdirSync(join(origin, "foundation/big"), { recursive: true });
    writeFileSync(
      join(origin, "foundation/big/data.ts"),
      Array.from({ length: 5000 }, (_, i) => `export const v${i} = ${i};`).join("\n"),
    );
    git(origin, ["add", "."]);
    git(origin, ["commit", "-qm", "big"], new Date(NOW.getTime() - 30 * DAY_MS));
    // This week: three one-line changes elsewhere.
    mkdirSync(join(origin, "tooling/small"), { recursive: true });
    for (let i = 1; i <= 3; i += 1) {
      writeFileSync(join(origin, "tooling/small/x.ts"), `export const x = ${i};\n`);
      git(origin, ["add", "."]);
      git(origin, ["commit", "-qm", `small ${i}`], new Date(NOW.getTime() - (4 - i) * DAY_MS));
    }

    const dueIn = (clone: string) => {
      const port = createGitPort(clone);
      port.fetchScanRef();
      return computeDueRuns({
        git: port,
        state: {},
        scanTipSha: port.revParse(SCAN_REF),
        now: NOW,
        mechanisms: [],
      }).map((run) => `${run.id}=${run.metric}`);
    };

    const full = join(root, "full");
    const shallow = join(root, "shallow");
    execFileSync("git", ["clone", "-q", `file://${origin}`, full]);
    // Match the truncated history in a cloud scout checkout.
    execFileSync("git", ["clone", "-q", "--depth", "2", `file://${origin}`, shallow]);

    expect(dueIn(full)).toEqual([]);
    expect(createGitPort(shallow).isShallow()).toBe(true);
    expect(dueIn(shallow)).toEqual([]);
    expect(createGitPort(shallow).isShallow()).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
