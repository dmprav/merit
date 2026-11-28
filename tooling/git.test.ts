import { readFileSync } from "node:fs";

import { describe, expect, test } from "vite-plus/test";

import { runGit, runGitBuffer } from "./git.ts";

describe("git runner", () => {
  test("imports only Node built-ins, because scripts CI runs before installing dependencies use it", () => {
    const source = readFileSync(new URL("./git.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/^import [^;]*? from "([^"]+)";$/gms)].map(
      ([, specifier]) => specifier,
    );

    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((specifier) => !specifier?.startsWith("node:"))).toEqual([]);
  });

  test("returns text or bytes, passes input and env, and captures stderr on failure", () => {
    const cwd = process.cwd();

    expect(runGit(cwd, ["--version"])).toMatch(/^git version/);
    expect(runGitBuffer(cwd, ["hash-object", "--stdin"], { input: "x" }).toString("utf8")).toMatch(
      /^[0-9a-f]{40,64}\n$/,
    );
    expect(
      runGit(cwd, ["var", "GIT_AUTHOR_IDENT"], {
        env: { GIT_AUTHOR_NAME: "Zed", GIT_AUTHOR_EMAIL: "zed@example.test" },
      }),
    ).toMatch(/^Zed <zed@example\.test> /);

    let failure: unknown;
    try {
      runGit(cwd, ["not-a-command"]);
    } catch (error) {
      failure = error;
    }

    expect(String((failure as { stderr?: unknown }).stderr)).toContain("is not a git command");
  });
});
