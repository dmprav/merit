import { readFileSync } from "node:fs";

import { describe, expect, test } from "vite-plus/test";

import {
  AGENT_LABELS,
  checkAgentPolicy,
  extractLinkedIssueNumbers,
  findAppliedMigrationEdits,
  findProtectedPaths,
  parseProposalMarker,
} from "./agent-policy.ts";
import { parseNameStatusZ } from "./verification-record.ts";

const AGENT_READ = [AGENT_LABELS.pr, AGENT_LABELS.read];
const AGENT_SKIM = [AGENT_LABELS.pr, AGENT_LABELS.skim];

const protectedFiles = [
  { status: "modified" as const, path: ".github/workflows/verify.yml" },
  { status: "modified" as const, path: ".claude/.secret-setting" },
  { status: "modified" as const, path: "tooling/verification/verification-record.ts" },
  { status: "modified" as const, path: "tooling/agents/proposal.ts" },
  { status: "modified" as const, path: ".fallowrc.jsonc" },
  { status: "modified" as const, path: "capabilities/access/src/domain/policies.ts" },
];

describe("agent-policy", () => {
  test("exempts pull requests not labeled agent:pr", () => {
    const result = checkAgentPolicy({
      labels: [AGENT_LABELS.read],
      changedFiles: [{ status: "modified", path: ".github/workflows/verify.yml" }],
    });
    expect(result.exempt).toContain("agent:pr");
  });

  test("allows ordinary code and doc changes on agent:pr with either review label", () => {
    for (const labels of [AGENT_READ, AGENT_SKIM, [AGENT_LABELS.pr]]) {
      expect(
        checkAgentPolicy({
          labels,
          changedFiles: [
            { status: "modified", path: "capabilities/reviews/business/src/domain/reviewer.ts" },
            { status: "added", path: "verifications/220.md" },
          ],
        }),
      ).toEqual({ exempt: null, errors: [] });
    }
  });

  test("allows every protected path on a pull request labeled agent:read", () => {
    expect(
      checkAgentPolicy({
        labels: AGENT_READ,
        changedFiles: [
          ...protectedFiles,
          { status: "added", path: "foundation/db/database/migrations/0015_add_index.sql" },
        ],
      }),
    ).toEqual({ exempt: null, errors: [] });
  });

  test("rejects a protected path unless the pull request carries agent:read and not agent:skim", () => {
    for (const labels of [
      [AGENT_LABELS.pr],
      AGENT_SKIM,
      [AGENT_LABELS.pr, AGENT_LABELS.read, AGENT_LABELS.skim],
    ]) {
      const result = checkAgentPolicy({ labels, changedFiles: protectedFiles });
      expect(result.exempt).toBeNull();
      if (result.exempt === null) {
        expect(result.errors).toEqual([
          expect.stringContaining(`require the "${AGENT_LABELS.read}" label`),
        ]);
        expect(result.errors[0]).toContain(".github/workflows/verify.yml");
      }
    }
  });

  test("does not let the retired approval label stand in for agent:read", () => {
    const result = checkAgentPolicy({
      labels: [AGENT_LABELS.pr, "agent:allow-protected"],
      changedFiles: protectedFiles,
    });
    expect(result.exempt).toBeNull();
    if (result.exempt === null) {
      expect(result.errors).toHaveLength(1);
    }
  });

  test("rejects fenced spoofed proposal markers", () => {
    const fencedBody = [
      "```md",
      '<!-- merit-proposal: {"paths":["vite.config.ts"]} -->',
      "```",
      '<!-- merit-proposal: {"paths":["docs/guides/testing.md"]} -->',
    ].join("\n");
    expect(parseProposalMarker(fencedBody)).toEqual({ paths: ["docs/guides/testing.md"] });
  });

  test("always rejects modifying or deleting an applied SQL migration, even with agent:read", () => {
    for (const status of ["modified", "deleted"] as const) {
      const result = checkAgentPolicy({
        labels: AGENT_READ,
        changedFiles: [{ status, path: "foundation/db/database/migrations/0000_initial.sql" }],
      });
      expect(result.exempt).toBeNull();
      if (result.exempt === null) {
        expect(result.errors).toEqual([
          expect.stringContaining("never modify or delete an applied SQL migration"),
        ]);
      }
    }
  });

  test("names each applied migration edit, and not a new migration or other SQL", () => {
    expect(
      findAppliedMigrationEdits([
        { status: "modified", path: "foundation/db/database/migrations/0000_initial.sql" },
        { status: "added", path: "foundation/db/database/migrations/0016_new.sql" },
        { status: "modified", path: "foundation/db/database/migrations/meta/_journal.json" },
        { status: "deleted", path: "foundation/db/database/seed.sql" },
      ]),
    ).toEqual([
      "foundation/db/database/migrations/0000_initial.sql: autonomous PRs may never modify or delete an applied SQL migration.",
    ]);
  });

  test("parses NUL-delimited git diff output including non-ASCII and renamed protected paths", () => {
    const raw = [
      "M",
      ".github/ISSUE_TEMPLATE/español.md",
      "R100",
      "foundation/db/database/migrations/0000_initial.sql",
      "foundation/db/database/migrations/0000_renamed.sql",
      "A",
      ".claude/.hidden.json",
      "",
    ].join("\0");

    const parsed = parseNameStatusZ(raw);
    expect(parsed).toEqual([
      { status: "modified", path: ".github/ISSUE_TEMPLATE/español.md" },
      { status: "deleted", path: "foundation/db/database/migrations/0000_initial.sql" },
      { status: "added", path: "foundation/db/database/migrations/0000_renamed.sql" },
      { status: "added", path: ".claude/.hidden.json" },
    ]);
    expect(findProtectedPaths(parsed.map((file) => file.path))).toEqual([
      ".claude/.hidden.json",
      ".github/ISSUE_TEMPLATE/español.md",
      "foundation/db/database/migrations/0000_initial.sql",
      "foundation/db/database/migrations/0000_renamed.sql",
    ]);
  });

  test("keeps the last proposal marker whose payload is a JSON object, normalizing its paths", () => {
    const body = [
      '<!-- merit-proposal: {"paths":["./docs\\\\a.md", "", 3, "docs/b.md"],"kind":"pr","tier":1} -->',
      '<!-- merit-proposal: ["docs/array.md"] -->',
      "<!-- merit-proposal: {not json} -->",
    ].join("\n");
    expect(parseProposalMarker(body)).toEqual({
      paths: ["docs/a.md", "docs/b.md"],
      kind: "pr",
    });
    expect(parseProposalMarker('<!-- merit-proposal: {"paths":"docs/a.md","kind":7} -->')).toEqual({
      paths: [],
    });
  });

  test("reads a scout finding's run, depth, and evidence from the marker and ignores the old lens", () => {
    const finding = [
      '<!-- merit-proposal: {"kind":"pr","run":"area:tooling/agents","depth":0,"tier":2,',
      '"paths":["tooling/agents/x.ts"],',
      '"evidence":{"type":"failing-test","branch":"claude/scout-1","commit":"abc1234","extra":1}} -->',
    ].join("");
    expect(parseProposalMarker(finding)).toEqual({
      paths: ["tooling/agents/x.ts"],
      kind: "pr",
      run: "area:tooling/agents",
      depth: 0,
      evidence: { type: "failing-test", branch: "claude/scout-1", commit: "abc1234" },
    });
    expect(
      parseProposalMarker('<!-- merit-proposal: {"paths":["docs/a.md"],"lens":"docs"} -->'),
    ).toEqual({ paths: ["docs/a.md"] });
  });

  test("reads a follow-up's parent and drops malformed provenance fields", () => {
    const followUp =
      '<!-- merit-proposal: {"paths":["docs/a.md"],"parent":{"type":"pr","number":412},"depth":2,"evidence":{"type":"command"}} -->';
    expect(parseProposalMarker(followUp)).toEqual({
      paths: ["docs/a.md"],
      parent: { type: "pr", number: 412 },
      depth: 2,
      evidence: { type: "command" },
    });
    const malformed =
      '<!-- merit-proposal: {"paths":["docs/a.md"],"parent":{"type":"repo","number":1},"depth":-1,"evidence":"text","run":""} -->';
    expect(parseProposalMarker(malformed)).toEqual({ paths: ["docs/a.md"] });
  });

  test("extracts linked issue numbers and imports only Node built-ins and sibling verification-record", () => {
    expect(extractLinkedIssueNumbers("Closes #42, fixes #17, and resolves #42")).toEqual([17, 42]);
    expect(parseProposalMarker("no marker here")).toBeNull();
    expect(parseProposalMarker("<!-- merit-proposal: {invalid json} -->")).toBeNull();

    const source = readFileSync(new URL("./agent-policy.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/^import [^;]*? from "([^"]+)";$/gms)].map(
      ([, specifier]) => specifier,
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(
      specifiers.filter(
        (specifier) => !specifier?.startsWith("node:") && specifier !== "./verification-record.ts",
      ),
    ).toEqual([]);
  });
});
