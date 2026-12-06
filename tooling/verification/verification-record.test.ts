import { readFileSync, rmSync } from "node:fs";

import { afterEach, describe, expect, test, vi } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";
import { isolateGitEnv, scratchDiff } from "./scratch-repo.ts";
import {
  checkRecordContent,
  checkVerificationRecord,
  extractRecordSections,
  findCiDeferrals,
  isNoneSection,
  parseNameStatusZ,
  parsePrNumber,
  readChangedFiles,
  RECORD_DIRECTORY,
  resolvePrRange,
  touchedPaths,
  type ChangedFile,
} from "./verification-record.ts";

const completeRecord = `# Verification record

## Checks run

- \`vp run test:ci\`: passed.

## Could not verify

- Live Clerk sign-in: the agent environment has no Clerk credentials.

## Did not verify

None.

## Dismissed review findings

None.
`;

const check = (changedFiles: ChangedFile[], records: Record<string, string> = {}, author = "dev") =>
  checkVerificationRecord({
    prNumber: 42,
    author,
    changedFiles,
    readRecord: (path) => records[path],
  });

const readScratchChanges = (dir: string, range: string): ChangedFile[] => {
  isolateGitEnv();
  return readChangedFiles(dir, range);
};

afterEach(() => {
  vi.unstubAllEnvs();
});

const codeChange: ChangedFile = { status: "modified", path: "foundation/ui/src/index.ts" };

describe("verification record", () => {
  test("accepts a pull request that adds its complete record", () => {
    expect(
      check([codeChange, { status: "added", path: "verifications/42.md" }], {
        "verifications/42.md": completeRecord,
      }),
    ).toEqual({ exempt: null, errors: [] });
  });

  test("rejects a record with a check left to CI in a gap", () => {
    const record = completeRecord.replace("None.", "- The browser suite. CI runs it.");

    expect(
      check([codeChange, { status: "added", path: "verifications/42.md" }], {
        "verifications/42.md": record,
      }),
    ).toEqual({
      exempt: null,
      errors: [
        expect.stringContaining(
          'verifications/42.md: "## Did not verify" lists a check left to CI ("The browser suite. CI runs it.")',
        ),
      ],
    });
  });

  test("reports structural errors before checking gap entries for CI deferrals", () => {
    const record = completeRecord
      .replace(
        "## Did not verify\n\nNone.",
        "## Did not verify\n\n- The browser suite. CI runs it.",
      )
      .replace("## Dismissed review findings\n\nNone.", "## Dismissed review findings");

    expect(
      check([codeChange, { status: "added", path: "verifications/42.md" }], {
        "verifications/42.md": record,
      }),
    ).toEqual({
      exempt: null,
      errors: [
        'verifications/42.md: "## Dismissed review findings" is empty; write "None." if nothing applies.',
      ],
    });
  });

  test("requires the record named after the pull request", () => {
    const result = check([codeChange]);
    expect(result).toEqual({
      exempt: null,
      errors: [
        "Add verifications/42.md describing how this change was verified. See docs/guides/verification.md#record-verification.",
      ],
    });
  });

  test("rejects adding or changing another pull request's record", () => {
    const result = check([codeChange, { status: "added", path: "verifications/41.md" }]);
    expect(result.exempt).toBeNull();
    expect(result).toMatchObject({
      errors: [
        expect.stringContaining(
          "verifications/41.md: a pull request may add or change only its own record",
        ),
        expect.stringContaining("Add verifications/42.md"),
      ],
    });
  });

  test("does not count a record that the pull request deletes", () => {
    const result = check([codeChange, { status: "deleted", path: "verifications/42.md" }]);
    expect(result).toMatchObject({ errors: [expect.stringContaining("Add verifications/42.md")] });
  });

  test("exempts dependency bots, record cleanup, and empty diffs", () => {
    expect(check([codeChange], {}, "renovate[bot]").exempt).toContain("renovate[bot]");
    expect(check([codeChange], {}, "dependabot[bot]").exempt).toContain("dependabot[bot]");
    expect(
      check([
        { status: "deleted", path: "verifications/40.md" },
        { status: "deleted", path: "verifications/41.md" },
      ]).exempt,
    ).toBe("The pull request only removes verification records.");
    expect(check([]).exempt).toBe("The pull request changes no files.");
  });

  test("still requires a record when cleanup comes with other changes", () => {
    const result = check([codeChange, { status: "deleted", path: "verifications/40.md" }]);
    expect(result).toMatchObject({ exempt: null, errors: [expect.stringContaining("Add")] });
  });

  test("requires every section, in order, with content", () => {
    expect(checkRecordContent("r.md", completeRecord)).toEqual([]);

    const reordered = completeRecord.replace("## Did not verify", "## Lessons");
    expect(checkRecordContent("r.md", reordered)).toEqual([
      expect.stringContaining(
        'Found: "## Checks run", "## Could not verify", "## Lessons", "## Dismissed review findings"',
      ),
    ]);

    const emptySection = completeRecord.replace(
      "None.\n\n## Dismissed",
      "<!-- todo -->\n\n## Dismissed",
    );
    expect(checkRecordContent("r.md", emptySection)).toEqual([
      'r.md: "## Did not verify" is empty; write "None." if nothing applies.',
    ]);

    expect(checkRecordContent("r.md", "# Verification record\n")).toEqual([
      expect.stringContaining("Found: none."),
    ]);
  });

  test("treats fenced code as content, not as section headings", () => {
    const quoted = completeRecord.replace(
      "## Did not verify\n\nNone.",
      "## Did not verify\n\n````md\n## Quoted heading\n```\n## Still quoted\n```\n````",
    );
    expect(checkRecordContent("r.md", quoted)).toEqual([]);

    const tildes = completeRecord.replace(
      "## Did not verify\n\nNone.",
      "## Did not verify\n\n~~~\n## Quoted heading\n~~~",
    );
    expect(checkRecordContent("r.md", tildes)).toEqual([]);
  });

  test("ignores headings and text inside HTML comments", () => {
    const commented = completeRecord.replace(
      "## Did not verify\n\nNone.",
      "## Did not verify\n\n<!-- placeholder\n## Lessons\nmore -->",
    );
    expect(checkRecordContent("r.md", commented)).toEqual([
      'r.md: "## Did not verify" is empty; write "None." if nothing applies.',
    ]);

    const inline = completeRecord.replace(
      "None.\n\n## Dismissed",
      "<!-- a --> None. <!-- b -->\n\n## Dismissed",
    );
    expect(checkRecordContent("r.md", inline)).toEqual([]);
  });

  test("extracts visible section bodies and identifies None sections", () => {
    const sections = extractRecordSections(completeRecord);
    expect(sections.get("Checks run")).toBe("- `vp run test:ci`: passed.");
    expect(sections.get("Did not verify")).toBe("None.");

    expect(isNoneSection(undefined)).toBe(true);
    expect(isNoneSection("")).toBe(true);
    expect(isNoneSection("None.")).toBe(true);
    expect(isNoneSection("- none")).toBe(true);
    expect(isNoneSection("- Retries failed deliveries.")).toBe(false);
  });

  test("detects gap entries that leave a check to CI", () => {
    const record = completeRecord
      .replace(
        "- Live Clerk sign-in: the agent environment has no Clerk credentials.",
        [
          "- Live Clerk sign-in: the agent environment has no Clerk credentials.",
          "- macOS teardown: CI runs only on Linux, so nothing exercises it.",
          "- macOS install: not covered by CI, and no Mac is available.",
          "- Windows paths: CI covers only Linux, so nothing ran them.",
        ].join("\n"),
      )
      .replace(
        "## Did not verify\n\nNone.",
        [
          "## Did not verify",
          "",
          "- Firefox, WebKit and mobile Playwright projects: left to PR CI.",
          "- The full application browser matrix and transport database suites were",
          "  left to CI. The local database run covered every capability suite.",
          "- A live model call: no provider key.",
          "- The `b.test.ts` browser run: left for CI.",
        ].join("\n"),
      );

    const diagnostics = findCiDeferrals("verifications/7.md", record);
    expect(diagnostics).toHaveLength(3);
    expect(diagnostics[0]).toContain(
      '"## Did not verify" lists a check left to CI ("Firefox, WebKit and mobile Playwright projects: left to PR CI.")',
    );
    expect(diagnostics[1]).toContain('("The full application browser matrix');
    expect(diagnostics[1]).toMatch(/…"\)/u);
    expect(diagnostics[2]).toContain("The `b.test.ts` browser run: left for CI.");
    expect(findCiDeferrals("verifications/7.md", completeRecord)).toEqual([]);
  });

  test.each([
    "Full local suite. CI runs the rest.",
    "Local smoke suite unavailable. CI runs smoke tests.",
    "PR CI runs all integration tests.",
    "PR CI runs all lint checks.",
    "Browser checks are covered because PR CI runs all browser tests.",
    "The pull request workflow runs type checks.",
    "Skipped the other shards locally. CI runs them.",
    "The commit hook failed locally. CI runs `architecture` on a built tree.",
    "The full ready suite. PR CI runs the affected checks.",
    "Browser and database suites: verified in PR CI rather than locally.",
    "Full workspace verification. The pull request workflow runs the affected checks.",
    "Skipped the browser suite. CI runs them. Only Firefox was tried locally.",
    "Skipped the browser suite. CI runs it.",
    "Skipped the browser suite. CI runs this.",
    "Skipped the browser suites. CI runs these.",
    "Skipped the browser suites. CI runs those.",
    "Skipped locally. CI runs browser suites.",
  ])("detects affirmative CI coverage in a gap: %s", (entry) => {
    const record = completeRecord.replace("None.", `- ${entry}`);
    expect(findCiDeferrals("verifications/7.md", record)).toHaveLength(1);
  });

  test.each([
    "CI does not run the macOS suite.",
    "Unknown whether CI runs all browser tests.",
    "macOS suite: CI runs neither macOS nor Windows checks.",
    "PR CI runs none of the required integration tests.",
    "PR CI runs zero integration tests.",
    "Browser tests: CI runs all tests except browser tests.",
    "The network suite: CI runs the integration tests, excluding network tests.",
    "Live suite: PR CI runs all but the credentialed checks.",
    "Cross-browser coverage: CI runs 0 of these tests.",
    "External providers: CI runs nothing against live services.",
    "Browser suite: not verified in PR CI.",
    "The failure has not appeared in the CI runs checked.",
    "Live sign-in: the pull request workflow runs only offline tests.",
    "The local repro failed, and CI runs on a newer kernel.",
    "Live sign-in: CI runs just the offline tests.",
    "Live sign-in: CI runs no credentialed tests.",
    "Live sign-in: CI runs the suite, not the credentialed tests.",
    "Live sign-in: CI runs the tests that never touch credentials.",
    "Live sign-in: CI runs the tests without credentials.",
    "Live sign-in: CI runs the tests unless they need credentials.",
    "Live services: CI runs nothing beyond the unit tests.",
  ])("preserves genuine gaps that mention CI: %s", (entry) => {
    const record = completeRecord.replace("None.", `- ${entry}`);
    expect(findCiDeferrals("verifications/7.md", record)).toEqual([]);
  });

  test("parses NUL-delimited git name-status output, splitting renames", () => {
    expect(
      parseNameStatusZ(
        [
          "A",
          "verifications/42.md",
          "M",
          "docs/README.md",
          "D",
          "old.ts",
          "R087",
          "verifications/41.md",
          "verifications/42.md",
          "C075",
          "docs/a.md",
          "docs/a copy.md",
          "T",
          "link",
          "",
        ].join("\0"),
      ),
    ).toEqual([
      { status: "added", path: "verifications/42.md" },
      { status: "modified", path: "docs/README.md" },
      { status: "deleted", path: "old.ts" },
      { status: "deleted", path: "verifications/41.md" },
      { status: "added", path: "verifications/42.md" },
      { status: "added", path: "docs/a copy.md" },
      { status: "modified", path: "link" },
    ]);
  });

  test("falls back to the default range when a flag or variable is unset or empty", () => {
    expect(resolvePrRange({})).toEqual({ base: "origin/main", head: "HEAD" });
    expect(resolvePrRange({ PR_BASE_SHA: "", PR_HEAD_SHA: "" })).toEqual({
      base: "origin/main",
      head: "HEAD",
    });
    expect(resolvePrRange({ PR_BASE_SHA: "b", PR_HEAD_SHA: "h" }, { base: "", head: "x" })).toEqual(
      {
        base: "b",
        head: "x",
      },
    );
  });

  test("lists each touched path once, a rename's old path included", () => {
    expect(
      touchedPaths(parseNameStatusZ(["R100", "a.ts", "b.ts", "M", "b.ts", ""].join("\0"))),
    ).toEqual(["a.ts", "b.ts"]);
  });

  test("accepts only a positive integer pull request number", () => {
    expect(parsePrNumber("42")).toBe(42);
    for (const value of ["", "abc", "0", "-3", "4.2", "042", " 42", "1e3", "99999999999999999"]) {
      expect(() => parsePrNumber(value), value).toThrow(
        `PR_NUMBER must be a positive integer; received "${value}".`,
      );
    }
  });

  test("rejects another record whose path git would quote", () => {
    const { dir, range } = scratchDiff({
      "foundation/ui/src/index.ts": "export {};\n",
      "verifications/42.md": completeRecord,
      "verifications/é.md": completeRecord,
    });
    try {
      const changedFiles = readScratchChanges(dir, range);
      expect(check(changedFiles, { "verifications/42.md": completeRecord })).toEqual({
        exempt: null,
        errors: [
          "verifications/é.md: a pull request may add or change only its own record, verifications/42.md. Move this record there.",
        ],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("imports only Node built-ins so CI can run it before installing dependencies", () => {
    const source = readFileSync(new URL("./verification-record.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/^import [^;]*? from "([^"]+)";$/gms)].map(
      ([, specifier]) => specifier,
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((specifier) => !specifier?.startsWith("node:"))).toEqual([]);
  });

  test("keeps records out of repository search", () => {
    // Ripgrep-based search reads .ignore, so agents searching for guidance skip
    // records while git, formatting, and secret scanning still include them.
    const ignored = readFileSync(`${REPO_ROOT}/.ignore`, "utf8").split(/\r?\n/);
    expect(ignored).toContain(`${RECORD_DIRECTORY}/`);
  });
});
