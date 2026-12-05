import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256HexSync } from "@merit/crypto/node";

import { runGit } from "../../git.ts";

export const fingerprint = (value: unknown) => sha256HexSync(JSON.stringify(value));

export const sourceDigests = (root: string, paths: string[]) =>
  paths.map((path) => {
    try {
      return [path, sha256HexSync(readFileSync(join(root, path)))];
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return [path, null];
      }
      throw error;
    }
  });

const gitOptions = { maxBuffer: 32 * 1024 * 1024 };

export const evalFiles = (root: string, args: string[]) =>
  [
    ...new Set(
      runGit(root, ["ls-files", "-z", ...args], gitOptions)
        .split("\0")
        .filter(Boolean),
    ),
  ].sort();

export const worktreeIdentity = (root: string) => {
  const head = runGit(root, ["rev-parse", "HEAD"], gitOptions).trim();
  return {
    head,
    sourceHash: fingerprint({
      head,
      edits: runGit(
        root,
        ["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"],
        gitOptions,
      ),
      untracked: sourceDigests(
        root,
        evalFiles(root, [
          "--others",
          "--exclude-standard",
          "--",
          ":(glob)app/**/*.ts",
          ":(glob)capabilities/**/*.ts",
          ":(glob)foundation/**/*.ts",
          ":(glob)interfaces/**/*.ts",
          ":(glob)tooling/**/*.ts",
        ]),
      ),
    }),
  };
};
