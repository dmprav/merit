import { execFileSync } from "node:child_process";

type GitOptions = {
  /** Largest output accepted, in bytes; Node's default is 1 MiB. */
  maxBuffer?: number;
  /** Variables added to the current environment. */
  env?: Readonly<Record<string, string>>;
  /** Text written to git's standard input. */
  input?: string;
};

const execOptions = ({ env, ...options }: GitOptions, cwd: string) => ({
  cwd,
  ...options,
  stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
  env: env ? { ...process.env, ...env } : process.env,
});

/**
 * Runs `git` in `cwd` and returns its output as text. Standard error is captured on the thrown
 * error, never printed. This imports only Node built-ins so scripts CI runs before installing
 * dependencies can use it.
 */
export const runGit = (cwd: string, args: readonly string[], options: GitOptions = {}): string => {
  return execFileSync("git", args, { ...execOptions(options, cwd), encoding: "utf8" });
};

/** Runs `git` like `runGit` but returns the raw output bytes, for content that is not text. */
export const runGitBuffer = (
  cwd: string,
  args: readonly string[],
  options: GitOptions = {},
): Buffer => {
  return execFileSync("git", args, execOptions(options, cwd));
};
