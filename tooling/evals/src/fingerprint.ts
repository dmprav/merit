import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const sourceDigests = (root: string, paths: string[]) =>
  paths.map((path) => {
    try {
      return [
        path,
        createHash("sha256")
          .update(readFileSync(join(root, path)))
          .digest("hex"),
      ];
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return [path, null];
      }
      throw error;
    }
  });

const evalGit = (root: string, args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });

export const evalFiles = (root: string, args: string[]) =>
  [
    ...new Set(
      evalGit(root, ["ls-files", "-z", ...args])
        .split("\0")
        .filter(Boolean),
    ),
  ].sort();

export const worktreeIdentity = (root: string) => {
  const head = evalGit(root, ["rev-parse", "HEAD"]).trim();
  return {
    head,
    sourceHash: fingerprint({
      head,
      edits: evalGit(root, ["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"]),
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
