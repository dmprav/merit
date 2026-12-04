import { execFileSync } from "node:child_process";

import { z } from "zod";

import { runGit } from "../../git.ts";

/** Runs `gh` with the given arguments and returns its standard output. */
export type GhExec = (args: readonly string[]) => string;

type ExecFile = (
  file: string,
  args: readonly string[],
  options: { cwd: string; encoding: "utf8"; maxBuffer: number },
) => string;

/** How a client resolves its repository from the environment and spawns `gh`; tests replace both. */
export type GhProcess = { env?: NodeJS.ProcessEnv; execFile?: ExecFile };

/** Paginated REST requests ask for GitHub's largest page; `gh api --paginate` follows every page. */
export const REST_PAGE_SIZE = 100;

/** GitHub's pull request files endpoint lists at most this many files, however many pages it serves. */
export const MAX_LISTED_PULL_FILES = 3000;

/** Paginated responses with long issue bodies exceed Node's 1 MiB default output buffer. */
const GH_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

/** Creates a `gh` runner in `repoRoot` that uses the environment's own `GH_TOKEN` or `gh auth` login. */
export const createGhExec = ({
  repoRoot,
  execFile = execFileSync,
}: {
  repoRoot: string;
  execFile?: ExecFile;
}): GhExec => {
  const options = { cwd: repoRoot, encoding: "utf8", maxBuffer: GH_MAX_BUFFER_BYTES } as const;
  return (args) => execFile("gh", args, options);
};

export type RepoIdentity = {
  owner: string;
  name: string;
};

/** Every REST request names this host, so neither `GH_HOST` nor `gh`'s default can redirect it. */
const GITHUB_HOST = "github.com";

const ownerAndName = (match: RegExpExecArray | null): RepoIdentity | null =>
  match?.[1] && match[2] ? { owner: match[1], name: match[2] } : null;

/** Parses owner/repo from a github.com HTTPS or SSH URL. */
const parseGitHubDotComUrl = (url: string): RepoIdentity | null =>
  ownerAndName(/^git@github\.com:([^/]+)\/([^/]+)$/i.exec(url)) ??
  ownerAndName(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/([^/]+)$/i.exec(url));

/**
 * Parses GitHub owner/repo from a git remote without invoking GraphQL: a github.com HTTPS or SSH
 * URL, or the cloud session's proxy URL for this checkout's own origin.
 */
export const parseGitHubRemote = (remoteUrl: string): RepoIdentity | null => {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  return (
    parseGitHubDotComUrl(trimmed) ??
    ownerAndName(/^https?:\/\/[^/]+\/git\/([^/]+)\/([^/]+)$/.exec(trimmed))
  );
};

/**
 * Parses `[github.com/]OWNER/REPO` (the `GH_REPO` format) or a github.com remote URL. Requests carry
 * no host, so `gh` sends them to github.com; a spec naming another host is rejected rather than
 * silently pointed at a same-named github.com repository.
 */
const parseGitHubRepoSpec = (spec: string): RepoIdentity | null => {
  const trimmed = spec.trim().replace(/\.git$/, "");
  // Only github.com URLs: a proxy-shaped URL could name any host, which requests would then ignore.
  const fromUrl = parseGitHubDotComUrl(trimmed);
  if (fromUrl) {
    return fromUrl;
  }
  const segments = trimmed.split("/");
  const isRepoPath =
    (segments.length === 2 || segments.length === 3) &&
    segments.every((segment) => segment.length > 0 && !/[\s:]/.test(segment));
  const onGitHubDotCom = segments.length === 2 || segments[0]?.toLowerCase() === "github.com";
  const [owner, name] = segments.slice(-2);
  return isRepoPath && onGitHubDotCom && owner && name ? { owner, name } : null;
};

const repoFromOrigin = (repoRoot: string): RepoIdentity => {
  const remoteUrl = runGit(repoRoot, ["remote", "get-url", "origin"]).trim();
  const parsed = parseGitHubRemote(remoteUrl);
  if (!parsed) {
    throw new Error(`Could not determine GitHub owner/repo from origin remote "${remoteUrl}".`);
  }
  return parsed;
};

/**
 * Reads the repository the way `gh` does: `GH_REPO` first, then `GITHUB_REPOSITORY` in Actions,
 * otherwise the `origin` remote.
 */
export const resolveRepoIdentity = (
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): RepoIdentity => {
  const ghRepo = env.GH_REPO?.trim();
  if (ghRepo) {
    const parsed = parseGitHubRepoSpec(ghRepo);
    if (!parsed) {
      throw new Error(
        `Invalid GH_REPO "${ghRepo}"; expected [github.com/]OWNER/REPO (only github.com repositories are supported).`,
      );
    }
    return parsed;
  }
  const [owner, name] =
    env.GITHUB_REPOSITORY?.trim()
      .match(/^([^/\s]+)\/([^/\s]+)$/)
      ?.slice(1) ?? [];
  return owner && name ? { owner, name } : repoFromOrigin(repoRoot);
};

/** The repository and the `gh api` requests every REST operation builds on. */
export type RestContext = {
  /** The repository, resolved on first use so a client can be built before it is needed. */
  repo: () => RepoIdentity;
  /** Prefixes `path` with the repository's `repos/<owner>/<name>` endpoint. */
  endpoint: (path: string) => string;
  /** Runs one request and returns its parsed JSON, or null for an empty response. */
  api: (args: readonly string[]) => unknown;
  /** Fetches every page of `endpoint`, validating each page against `pageSchema`. */
  paginate: <T extends z.ZodType>(endpoint: string, pageSchema: T) => z.output<T>[];
  /** Sends `fields` as `-f` form fields to `endpoint` with the given method. */
  send: (
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    endpoint: string,
    fields?: readonly string[],
  ) => unknown;
};

export const createRestContext = (resolveRepo: () => RepoIdentity, exec: GhExec): RestContext => {
  let resolved: RepoIdentity | undefined;

  const repo = () => (resolved ??= resolveRepo());

  const api = (args: readonly string[]): unknown => {
    const raw = exec(["api", "--hostname", GITHUB_HOST, ...args]);
    return raw.trim() ? JSON.parse(raw) : null;
  };

  return {
    repo,
    endpoint: (path) => `repos/${repo().owner}/${repo().name}/${path}`,
    api,
    paginate: (endpoint, pageSchema) =>
      z.array(pageSchema).parse(api(["--paginate", "--slurp", endpoint])),
    send: (method, endpoint, fields = []) =>
      api([endpoint, "-X", method, ...fields.flatMap((field) => ["-f", field])]),
  };
};
