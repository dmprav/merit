import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test, vi } from "vite-plus/test";

import { AGENT_LABELS } from "../verification/agent-policy.ts";
import {
  createGhExec,
  createGitHubGitDataClient,
  createGitHubIssueClient,
  createGitHubRestClient,
  MAX_LISTED_PULL_FILES,
  parseGitHubRemote,
  resolveRepoIdentity,
} from "./github.ts";

const repo = { owner: "dmprav", name: "merit" };

/** Records each `gh` invocation and answers it with `respond`'s JSON, or empty output for `undefined`. */
const fakeGh = (respond: (args: readonly string[]) => unknown = () => undefined) => {
  const calls: string[][] = [];

  const exec = (args: readonly string[]) => {
    calls.push([...args]);
    const response = respond(args);
    return response === undefined ? "" : JSON.stringify(response);
  };

  return { calls, exec };
};

const tempDirs: string[] = [];

const createTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Puts a real `gh` executable on a PATH that records each call's argv and `GH_TOKEN` and prints
 * `response` as JSON, so a client can be tested with its default process runner.
 */
const createFakeGhFixture = (response: unknown) => {
  const dir = createTempDir("merit-github-");
  const payloadPath = join(dir, "response.json");
  const capturePath = join(dir, "captures.jsonl");
  writeFileSync(payloadPath, JSON.stringify(response), "utf8");
  writeFileSync(capturePath, "", "utf8");
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env node",
      'const { appendFileSync, readFileSync } = require("node:fs");',
      `appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv: process.argv.slice(2), token: process.env.GH_TOKEN ?? null }) + "\\n");`,
      `process.stdout.write(readFileSync(${JSON.stringify(payloadPath)}, "utf8"));`,
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(join(dir, "gh"), 0o755);

  return {
    dir,
    env: (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
      ...process.env,
      ...extra,
      PATH: `${dir}:${process.env.PATH ?? ""}`,
    }),
    readCaptures: (): Array<{ argv: string[]; token: string | null }> =>
      readFileSync(capturePath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { argv: string[]; token: string | null }),
  };
};

const endpointOf = (args: readonly string[]) => args.find((arg) => arg.startsWith("repos/")) ?? "";

const restIssue = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  state: "open",
  title: `Issue ${number}`,
  body: null,
  labels: [{ name: AGENT_LABELS.ready }],
  comments: 0,
  ...extra,
});

const restPull = {
  number: 221,
  title: "refactor: tidy",
  body: "Closes #120",
  user: { login: "agent" },
  state: "closed",
  merged_at: null,
  closed_at: "2026-01-02T00:00:00Z",
  labels: [{ name: AGENT_LABELS.pr }],
  head: { ref: "claude/issue-120", sha: "abc1234" },
};

const openedPull = { number: 221, html_url: "https://github.com/pr/221", head: { ref: "b" } };

const respondLikeGitHub = (args: readonly string[]): unknown => {
  const endpoint = endpointOf(args);
  if (args.includes("POST") && endpoint.endsWith("/issues")) {
    return {
      number: 400,
      html_url: "https://github.com/dmprav/merit/issues/400",
      labels: [{ name: AGENT_LABELS.desk }],
    };
  }
  if (endpoint.includes("/check-runs")) {
    return [
      {
        check_runs: [
          {
            id: 1,
            name: "verify",
            status: "completed",
            conclusion: null,
            completed_at: "2026-01-01T01:00:00Z",
          },
        ],
      },
    ];
  }
  if (endpoint.includes("/status")) {
    return [{ statuses: [{ context: "ci", state: "success" }] }];
  }
  if (endpoint.endsWith("/commits/abc1234")) {
    return { commit: { committer: { date: "2026-01-01T00:30:00Z" } } };
  }
  if (endpoint.includes("/pulls/221/files?")) {
    return [
      [
        { filename: "docs/a.md" },
        { filename: "docs/new-name.md", previous_filename: "docs/old-name.md" },
      ],
    ];
  }
  if (endpoint.includes("/pulls/221/reviews?")) {
    return [
      [
        {
          user: { login: "dev" },
          author_association: "OWNER",
          body: "Please change this.",
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-01-01T02:00:00Z",
        },
      ],
      [
        { user: { login: "coderabbitai[bot]", type: "Bot" }, body: "ok", state: "APPROVED" },
        { user: null, body: null, submitted_at: null },
      ],
    ];
  }
  if (endpoint.includes("/pulls?state=open&per_page")) {
    return [[restPull]];
  }
  if (endpoint.includes("/pulls?state=open")) {
    return [];
  }
  if (endpoint.endsWith("/pulls") || endpoint.endsWith("/pulls/221")) {
    return endpoint.endsWith("/pulls") ? openedPull : restPull;
  }
  if (endpoint.includes("/pulls/221/comments?")) {
    return [
      [
        {
          id: 5,
          path: "a.ts",
          author_association: "NONE",
          user: { login: "coderabbitai" },
          body: "Fix",
          created_at: "2026-01-01T03:00:00Z",
        },
      ],
    ];
  }
  if (endpoint.includes("/comments?")) {
    return [
      [
        {
          id: 11,
          body: "first",
          author_association: "MEMBER",
          created_at: "2026-01-01T04:00:00Z",
          user: { login: "dmprav", type: "User" },
        },
      ],
      [
        {
          id: 12,
          body: null,
          created_at: "2026-01-01T05:00:00Z",
          user: { login: "coderabbitai[bot]", type: "Bot" },
        },
      ],
    ];
  }
  if (endpoint.includes("/issues?state=")) {
    return [[restIssue(120), restIssue(221, { pull_request: {} })]];
  }
  if (endpoint.endsWith("/issues/120")) {
    return restIssue(120, { comments: 2 });
  }
  return undefined;
};

describe("GitHub REST client", () => {
  test("sends every queue operation as a gh api REST request, never a GraphQL-backed gh command", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    client.getIssue(120);
    client.listOpenIssues(AGENT_LABELS.ready);
    client.listIssueComments(120);
    client.getPull(221);
    client.listClosedIssues(AGENT_LABELS.pr, "2026-01-01T00:00:00Z");
    client.listReviewComments(221);
    client.listReviews(221);
    client.listPullFiles(221);
    client.listCommitChecks("abc1234");
    client.getCommitDate("abc1234");
    client.postIssueComment(120, "hello");
    client.addLabels(221, [AGENT_LABELS.pr]);
    client.removeLabel(221, AGENT_LABELS.skim);
    client.closeIssueAsNotPlanned(120);
    client.createIssue({ title: "Agent desk", body: "B", labels: [AGENT_LABELS.desk] });
    client.updateIssueBody(400, "B2");
    client.findOpenPull({ head: "b", base: "main" });
    client.createPull({ title: "t", head: "b", base: "main", body: "x" });

    expect(calls).toHaveLength(19);
    for (const args of calls) {
      expect(args.slice(0, 3)).toEqual(["api", "--hostname", "github.com"]);
      expect(endpointOf(args)).toMatch(/^repos\/dmprav\/merit\//);
      expect(args).not.toContain("graphql");
    }
  });

  test("flattens paginated pages and maps REST fields to the queue's shapes", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    expect(client.listIssueComments(120)).toEqual([
      {
        id: 11,
        body: "first",
        authorAssociation: "MEMBER",
        createdAt: "2026-01-01T04:00:00Z",
        isBot: false,
      },
      { id: 12, body: "", authorAssociation: "", createdAt: "2026-01-01T05:00:00Z", isBot: true },
    ]);
    expect(calls.at(-1)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--paginate",
      "--slurp",
      "repos/dmprav/merit/issues/120/comments?per_page=100",
    ]);

    expect(client.listOpenIssues(AGENT_LABELS.pr).map((item) => item.isPullRequest)).toEqual([
      false,
      true,
    ]);
    expect(endpointOf(calls.at(-1) ?? [])).toBe(
      "repos/dmprav/merit/issues?state=open&per_page=100&labels=agent%3Apr",
    );
    expect(client.getIssue(120)).toMatchObject({
      body: "",
      commentCount: 2,
      labels: ["agent:ready"],
    });
    expect(client.getPull(221)).toMatchObject({
      headRefName: "claude/issue-120",
      headSha: "abc1234",
      state: "closed",
      mergedAt: null,
      closedAt: "2026-01-02T00:00:00Z",
    });
    expect(client.listCommitChecks("abc1234")).toEqual({
      checkRuns: [
        {
          id: 1,
          name: "verify",
          status: "completed",
          conclusion: null,
          completedAt: "2026-01-01T01:00:00Z",
        },
      ],
      statuses: [{ context: "ci", state: "success" }],
    });
    expect(client.getCommitDate("abc1234")).toBe("2026-01-01T00:30:00Z");
    expect(client.listPullFiles(221)).toEqual([
      "docs/a.md",
      "docs/new-name.md",
      "docs/old-name.md",
    ]);
    expect(client.listReviews(221)).toEqual([
      {
        body: "Please change this.",
        state: "CHANGES_REQUESTED",
        authorAssociation: "OWNER",
        isBot: false,
        submittedAt: "2026-01-01T02:00:00Z",
      },
      {
        body: "ok",
        state: "APPROVED",
        authorAssociation: "",
        isBot: true,
        submittedAt: null,
      },
      { body: "", state: "COMMENTED", authorAssociation: "", isBot: false, submittedAt: null },
    ]);
    expect(client.listReviewComments(221)).toMatchObject([
      { id: 5, user: { login: "coderabbitai" }, created_at: "2026-01-01T03:00:00Z" },
    ]);
  });

  test("reads when an issue or pull request opened, closed, and merged", () => {
    const { exec } = fakeGh(() => [
      [
        restIssue(7, {
          state: "closed",
          created_at: "2026-01-01T00:00:00Z",
          closed_at: "2026-01-02T00:00:00Z",
        }),
        restIssue(8, {
          state: "closed",
          created_at: "2026-01-01T01:00:00Z",
          closed_at: "2026-01-02T01:00:00Z",
          pull_request: { merged_at: "2026-01-02T01:00:00Z" },
        }),
        restIssue(9, { state: "closed", pull_request: { merged_at: null } }),
      ],
    ]);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    expect(
      client
        .listClosedIssues(AGENT_LABELS.pr, "2026-01-01T00:00:00Z")
        .map(({ number, createdAt, closedAt, mergedAt }) => ({
          number,
          createdAt,
          closedAt,
          mergedAt,
        })),
    ).toEqual([
      {
        number: 7,
        createdAt: "2026-01-01T00:00:00Z",
        closedAt: "2026-01-02T00:00:00Z",
        mergedAt: null,
      },
      {
        number: 8,
        createdAt: "2026-01-01T01:00:00Z",
        closedAt: "2026-01-02T01:00:00Z",
        mergedAt: "2026-01-02T01:00:00Z",
      },
      { number: 9, createdAt: "", closedAt: null, mergedAt: null },
    ]);
  });

  test("files an issue with its labels and replaces an issue's body through REST", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    expect(
      client.createIssue({ title: "Agent desk", body: "B", labels: [AGENT_LABELS.desk] }),
    ).toEqual({ number: 400, url: "https://github.com/dmprav/merit/issues/400" });
    client.updateIssueBody(400, "B2");

    expect(calls).toEqual([
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues",
        "-X",
        "POST",
        "-f",
        "title=Agent desk",
        "-f",
        "body=B",
        "-f",
        "labels[]=agent:desk",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/400",
        "-X",
        "PATCH",
        "-f",
        "body=B2",
      ],
    ]);
  });

  test("reports a pull request's files as unknown once GitHub's listing reaches its cap", () => {
    const pageOf = (count: number, from: number) =>
      Array.from({ length: count }, (_, index) => ({ filename: `docs/f${from + index}.md` }));

    const listing = (count: number) =>
      createGitHubRestClient({
        repoRoot: "/repo",
        repo,
        exec: fakeGh(() =>
          Array.from({ length: Math.ceil(count / 100) }, (_, page) =>
            pageOf(Math.min(100, count - page * 100), page * 100),
          ),
        ).exec,
      }).listPullFiles(221);

    expect(MAX_LISTED_PULL_FILES).toBe(3000);
    expect(listing(MAX_LISTED_PULL_FILES - 1)).toHaveLength(MAX_LISTED_PULL_FILES - 1);
    expect(listing(MAX_LISTED_PULL_FILES)).toBeNull();
  });

  test("lists every open pull request, labeled or not", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    expect(client.listOpenPulls().map((pr) => pr.number)).toEqual([221]);
    expect(endpointOf(calls.at(-1) ?? [])).toBe("repos/dmprav/merit/pulls?state=open&per_page=100");
  });

  test("treats removing a label the issue no longer has as done, and rethrows other failures", () => {
    const failWith = (message: string) => () => {
      throw new Error(message);
    };

    const remove = (exec: () => string) =>
      createGitHubRestClient({ repoRoot: "/repo", repo, exec }).removeLabel(
        120,
        AGENT_LABELS.inProgress,
      );

    expect(() => remove(failWith("gh: Label does not exist (HTTP 404)"))).not.toThrow();
    expect(() => remove(failWith("gh: Server Error (HTTP 500)"))).toThrow("HTTP 500");
    expect(() => remove(failWith("gh api issues/404/labels: Server Error (HTTP 500)"))).toThrow(
      "HTTP 500",
    );
  });

  test("lists closed issues updated since a time, as a labeled REST query", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    client.listClosedIssues(AGENT_LABELS.pr, "2026-01-01T00:00:00Z");

    expect(endpointOf(calls.at(-1) ?? [])).toBe(
      "repos/dmprav/merit/issues?state=closed&per_page=100&labels=agent%3Apr&since=2026-01-01T00%3A00%3A00Z",
    );
  });

  test("lists comment ids and authors, posts comments returning their id, and patches by id", () => {
    const { calls, exec } = fakeGh((args) => {
      const endpoint = endpointOf(args);
      if (endpoint.includes("/issues/42/comments?")) {
        return [
          [{ id: 7, body: "a", user: { login: "bot" } }],
          [{ id: 8, body: null, user: null }],
        ];
      }
      return endpoint.endsWith("/issues/42/comments") ? { id: 99 } : undefined;
    });
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    expect(client.listIssueCommentEntries(42)).toEqual([
      { id: 7, body: "a", authorLogin: "bot" },
      { id: 8, body: "", authorLogin: null },
    ]);
    expect(client.postIssueComment(42, "hi")).toBe(99);
    client.updateIssueComment(7, "edited");

    expect(calls).toEqual([
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        "--slurp",
        "repos/dmprav/merit/issues/42/comments?per_page=100",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/42/comments",
        "-X",
        "POST",
        "-f",
        "body=hi",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/comments/7",
        "-X",
        "PATCH",
        "-f",
        "body=edited",
      ],
    ]);
  });

  test("writes comments, labels, closures, and pull requests as form fields", () => {
    const { calls, exec } = fakeGh(respondLikeGitHub);
    const client = createGitHubRestClient({ repoRoot: "/repo", repo, exec });

    client.postIssueComment(120, "body with = sign");
    client.addLabels(120, [AGENT_LABELS.needsHuman]);
    client.removeLabel(120, AGENT_LABELS.inProgress);
    client.closeIssueAsNotPlanned(120);
    expect(client.findOpenPull({ head: "claude/x", base: "main" })).toBeNull();
    expect(client.createPull({ title: "T", head: "claude/x", base: "main", body: "B" })).toEqual({
      number: 221,
      url: "https://github.com/pr/221",
      headRefName: "b",
    });

    expect(calls).toEqual([
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/120/comments",
        "-X",
        "POST",
        "-f",
        "body=body with = sign",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/120/labels",
        "-X",
        "POST",
        "-f",
        "labels[]=agent:needs-human",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/120/labels/agent%3Ain-progress",
        "-X",
        "DELETE",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues/120",
        "-X",
        "PATCH",
        "-f",
        "state=closed",
        "-f",
        "state_reason=not_planned",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/pulls?state=open&head=dmprav%3Aclaude%2Fx&base=main&per_page=10",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/pulls",
        "-X",
        "POST",
        "-f",
        "title=T",
        "-f",
        "head=claude/x",
        "-f",
        "base=main",
        "-f",
        "body=B",
      ],
    ]);
  });
});

describe("repository identity", () => {
  const createRepoWithOrigin = (origin: string) => {
    const repoDir = createTempDir("merit-repo-identity-");
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["remote", "add", "origin", origin], { cwd: repoDir });
    return repoDir;
  };

  test("parses GitHub owner/repo from SSH, HTTPS, and cloud proxy remote URLs", () => {
    expect(parseGitHubRemote("git@github.com:dmprav/merit.git")).toEqual(repo);
    expect(parseGitHubRemote("https://github.com/dmprav/merit.git")).toEqual(repo);
    expect(parseGitHubRemote("http://local_proxy@127.0.0.1:41234/git/dmprav/merit")).toEqual(repo);
    expect(parseGitHubRemote("https://example.com/not-a-repo")).toBeNull();
  });

  test("resolves the repository with GH_REPO, then GITHUB_REPOSITORY, then the origin remote", () => {
    const repoDir = createRepoWithOrigin("https://github.com/fork-owner/merit.git");

    expect(
      resolveRepoIdentity(repoDir, {
        GH_REPO: "github.com/dmprav/merit",
        GITHUB_REPOSITORY: "o/r",
      }),
    ).toEqual(repo);
    expect(
      resolveRepoIdentity(repoDir, { GH_REPO: "   ", GITHUB_REPOSITORY: "ci-owner/merit" }),
    ).toEqual({ owner: "ci-owner", name: "merit" });
    expect(resolveRepoIdentity(repoDir, {})).toEqual({ owner: "fork-owner", name: "merit" });
  });

  test("reads GH_REPO as OWNER/REPO, github.com/OWNER/REPO, or a GitHub URL and rejects anything else", () => {
    for (const spec of [
      "dmprav/merit",
      "github.com/dmprav/merit.git",
      "https://github.com/dmprav/merit.git",
    ]) {
      expect(resolveRepoIdentity("/nonexistent", { GH_REPO: spec })).toEqual(repo);
    }
    for (const spec of ["https://only-one", "not a repo", "a/b/c/d", "invalid-spec"]) {
      expect(() => resolveRepoIdentity("/nonexistent", { GH_REPO: spec })).toThrow(
        /Invalid GH_REPO/,
      );
    }
  });

  test("rejects a GH_REPO on another host instead of sending its requests to github.com", () => {
    expect(resolveRepoIdentity("/nonexistent", { GH_REPO: "GitHub.com/dmprav/merit" })).toEqual(
      repo,
    );
    for (const spec of [
      "git.example.com/dmprav/merit",
      "https://git.example.com/dmprav/merit.git",
      "git@git.example.com:dmprav/merit.git",
      "https://git.example.com/git/dmprav/merit",
      "http://local_proxy@127.0.0.1:41234/git/dmprav/merit",
    ]) {
      expect(() => resolveRepoIdentity("/nonexistent", { GH_REPO: spec })).toThrow(
        /Invalid GH_REPO .*only github\.com repositories are supported/,
      );
    }
  });

  test("reads the repository on the first request, so building a client touches neither git nor gh", () => {
    const { calls, exec } = fakeGh(() => [[]]);
    const client = createGitHubIssueClient({ repoRoot: "/nonexistent", env: {}, exec });

    expect(calls).toEqual([]);
    expect(() => client.listIssues({ state: "open" })).toThrow();
    expect(calls).toEqual([]);
  });
});

describe("gh credentials", () => {
  test("runs gh in the repository with a large output buffer and the environment's own credentials", () => {
    const runs: Array<{ file: string; args: readonly string[]; cwd: string; env?: unknown }> = [];
    const buffers: number[] = [];

    const execFile = (
      file: string,
      args: readonly string[],
      options: { cwd: string; maxBuffer: number },
    ) => {
      buffers.push(options.maxBuffer);
      runs.push({
        file,
        args,
        cwd: options.cwd,
        ...("env" in options ? { env: options.env } : {}),
      });
      return "ok";
    };

    expect(createGhExec({ repoRoot: "/repo", execFile })(["api"])).toBe("ok");

    expect(runs).toEqual([{ file: "gh", args: ["api"], cwd: "/repo" }]);
    expect(buffers.every((bytes) => bytes > 1024 * 1024)).toBe(true);
  });

  test("sends queue requests with the runner's own credentials", () => {
    const fixture = createFakeGhFixture("");
    vi.stubEnv("PATH", fixture.env().PATH);
    vi.stubEnv("GH_TOKEN", "runner-token");

    createGitHubRestClient({ repoRoot: fixture.dir, repo }).removeLabel(9, AGENT_LABELS.skim);

    expect(fixture.readCaptures()).toEqual([
      {
        argv: [
          "api",
          "--hostname",
          "github.com",
          "repos/dmprav/merit/issues/9/labels/agent%3Askim",
          "-X",
          "DELETE",
        ],
        token: "runner-token",
      },
    ]);
  });
});

/** Answers issue requests like GitHub REST: list pages, comment pages, one issue, or a created issue. */
const respondToIssueRequests = (args: readonly string[]): unknown => {
  const endpoint = endpointOf(args);
  if (endpoint.includes("/comments?")) {
    return [
      [
        {
          id: 21,
          body: "Not now.",
          author_association: "OWNER",
          created_at: "2026-11-20T10:00:00Z",
        },
      ],
    ];
  }
  if (endpoint.includes("/issues?")) {
    return [
      [
        restIssue(7, { state: "closed", labels: [{ name: AGENT_LABELS.wontfix }], comments: 1 }),
        restIssue(8, { state: "closed", labels: [], comments: 0 }),
      ],
      [restIssue(9, { pull_request: {} })],
    ];
  }
  if (args.includes("POST")) {
    return {
      number: 400,
      html_url: "https://github.com/dmprav/merit/issues/400",
      labels: [{ name: "Agent:Ready" }, { name: "type:maintenance" }],
    };
  }
  return restIssue(219, { title: "chore: agent scout state", body: "state" });
};

describe("GitHub issue client", () => {
  test("sends every scout and proposal operation as a gh api REST request, never GraphQL", () => {
    const { calls, exec } = fakeGh(respondToIssueRequests);
    const client = createGitHubIssueClient({ repoRoot: "/repo", repo, exec });

    client.listIssues({ state: "closed", label: AGENT_LABELS.wontfix, withComments: true });
    client.viewIssue(219);
    client.createIssue({ title: "T", body: "B", labels: [AGENT_LABELS.ready] });

    expect(calls).toHaveLength(4);
    for (const args of calls) {
      expect(args.slice(0, 3)).toEqual(["api", "--hostname", "github.com"]);
      expect(endpointOf(args)).toMatch(/^repos\/dmprav\/merit\//);
      expect(args).not.toContain("graphql");
    }
  });

  test("pages through every issue, drops pull requests, and fetches comments only where they exist", () => {
    const { calls, exec } = fakeGh(respondToIssueRequests);
    const client = createGitHubIssueClient({ repoRoot: "/repo", repo, exec });

    expect(
      client.listIssues({ state: "closed", label: AGENT_LABELS.wontfix, withComments: true }),
    ).toEqual([
      {
        number: 7,
        title: "Issue 7",
        state: "CLOSED",
        body: "",
        labels: ["wontfix"],
        comments: [{ body: "Not now.", authorAssociation: "OWNER" }],
      },
      { number: 8, title: "Issue 8", state: "CLOSED", body: "", labels: [], comments: [] },
    ]);
    expect(client.listIssues({ state: "open" }).map((issue) => issue.comments)).toEqual([[], []]);

    expect(calls).toEqual([
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        "--slurp",
        "repos/dmprav/merit/issues?state=closed&per_page=100&labels=wontfix",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        "--slurp",
        "repos/dmprav/merit/issues/7/comments?per_page=100",
      ],
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        "--slurp",
        "repos/dmprav/merit/issues?state=open&per_page=100",
      ],
    ]);
  });

  test("reads the scout state issue with GET", () => {
    const { calls, exec } = fakeGh(respondToIssueRequests);
    const client = createGitHubIssueClient({ repoRoot: "/repo", repo, exec });

    expect(client.viewIssue(219)).toEqual({
      number: 219,
      state: "OPEN",
      title: "chore: agent scout state",
      body: "state",
    });
    expect(calls).toEqual([["api", "--hostname", "github.com", "repos/dmprav/merit/issues/219"]]);
  });

  test("files an issue with every label as a POST form field and returns its URL", () => {
    const { calls, exec } = fakeGh(respondToIssueRequests);
    const client = createGitHubIssueClient({ repoRoot: "/repo", repo, exec });

    expect(
      client.createIssue({
        title: "T",
        body: "B",
        labels: [AGENT_LABELS.ready, AGENT_LABELS.maintenance],
      }),
    ).toBe("https://github.com/dmprav/merit/issues/400");

    expect(calls).toEqual([
      [
        "api",
        "--hostname",
        "github.com",
        "repos/dmprav/merit/issues",
        "-X",
        "POST",
        "-f",
        "title=T",
        "-f",
        "body=B",
        "-f",
        "labels[]=agent:ready",
        "-f",
        "labels[]=type:maintenance",
      ],
    ]);
  });

  test("fails with the created issue's URL when GitHub silently drops a requested label", () => {
    const { exec } = fakeGh(() => ({
      number: 401,
      html_url: "https://github.com/dmprav/merit/issues/401",
      labels: [{ name: "type:maintenance" }],
    }));
    const client = createGitHubIssueClient({ repoRoot: "/repo", repo, exec });

    expect(() =>
      client.createIssue({
        title: "T",
        body: "B",
        labels: [AGENT_LABELS.proposed, AGENT_LABELS.design, AGENT_LABELS.maintenance],
      }),
    ).toThrow(
      "Issue created at https://github.com/dmprav/merit/issues/401, but GitHub did not apply requested label(s): agent:proposed, agent:design.",
    );
  });

  test("reads issue pages larger than Node's 1 MiB default output buffer", () => {
    const largeBody = "x".repeat(400_000);
    const fixture = createFakeGhFixture([
      [1, 2, 3, 4].map((number) => restIssue(number, { state: "closed", body: largeBody })),
    ]);
    vi.stubEnv("PATH", fixture.env().PATH);
    const client = createGitHubIssueClient({ repoRoot: fixture.dir, repo });

    const issues = client.listIssues({ state: "closed" });

    expect(issues).toHaveLength(4);
    expect(issues[0]?.body).toHaveLength(400_000);
  });
});

describe("GitHub git data client", () => {
  const prefix = ["api", "--hostname", "github.com"];

  /** A `gh` that fails the way the real one does: the status on stderr, and the error carrying it. */
  const failingGh = (status: number, message: string) => {
    const calls: string[][] = [];

    const exec = (args: readonly string[]): string => {
      calls.push([...args]);
      throw Object.assign(new Error(`Command failed: gh ${args.join(" ")}`), {
        stderr: `gh: ${message} (HTTP ${status})\n`,
      });
    };

    return { calls, exec };
  };

  test("reads the branch head, then the state file at that commit, decoding its base64 content", () => {
    const { calls, exec } = fakeGh((args) =>
      endpointOf(args).includes("/git/ref/")
        ? { object: { sha: "head1" } }
        : { encoding: "base64", content: Buffer.from('{"version":1}\n').toString("base64") },
    );
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec });

    expect(client.getBranchHead("scout-state")).toBe("head1");
    expect(client.readFileAtCommit({ path: "scout-state.json", commitSha: "head1" })).toBe(
      '{"version":1}\n',
    );
    expect(calls).toEqual([
      [...prefix, "repos/dmprav/merit/git/ref/heads/scout-state"],
      [...prefix, "repos/dmprav/merit/contents/scout-state.json?ref=head1"],
    ]);
  });

  test("reads a missing branch or file as null and rethrows every other failure", () => {
    const missing = createGitHubGitDataClient({
      repoRoot: "/repo",
      repo,
      exec: failingGh(404, "Not Found").exec,
    });
    expect(missing.getBranchHead("scout-state")).toBeNull();
    expect(missing.readFileAtCommit({ path: "scout-state.json", commitSha: "x" })).toBeNull();

    const forbidden = createGitHubGitDataClient({
      repoRoot: "/repo",
      repo,
      exec: failingGh(403, "Forbidden").exec,
    });
    expect(() => forbidden.getBranchHead("scout-state")).toThrow(/Command failed/);
  });

  test("commits one file through blob, tree, and commit requests with the parent", () => {
    const { calls, exec } = fakeGh((args) => {
      const endpoint = endpointOf(args);
      return { sha: endpoint.slice(endpoint.lastIndexOf("/") + 1) + "-sha" };
    });
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec });

    expect(
      client.createCommitWithFile({
        path: "scout-state.json",
        content: "{}\n",
        message: "chore(scout): start records",
        parent: "head1",
      }),
    ).toBe("commits-sha");
    expect(calls).toEqual([
      [
        ...prefix,
        "repos/dmprav/merit/git/blobs",
        "-X",
        "POST",
        "-f",
        "content={}\n",
        "-f",
        "encoding=utf-8",
      ],
      [
        ...prefix,
        "repos/dmprav/merit/git/trees",
        "-X",
        "POST",
        "-f",
        "tree[][path]=scout-state.json",
        "-f",
        "tree[][mode]=100644",
        "-f",
        "tree[][type]=blob",
        "-f",
        "tree[][sha]=blobs-sha",
      ],
      [
        ...prefix,
        "repos/dmprav/merit/git/commits",
        "-X",
        "POST",
        "-f",
        "message=chore(scout): start records",
        "-f",
        "tree=trees-sha",
        "-f",
        "parents[]=head1",
      ],
    ]);
  });

  test("commits a root commit without parents for the first write", () => {
    const { calls, exec } = fakeGh(() => ({ sha: "any" }));
    createGitHubGitDataClient({ repoRoot: "/repo", repo, exec }).createCommitWithFile({
      path: "scout-state.json",
      content: "{}",
      message: "m",
      parent: null,
    });
    expect(calls.at(-1)?.join(" ")).not.toContain("parents");
  });

  test("moves the branch only by fast-forward, as a non-forced PATCH", () => {
    const { calls, exec } = fakeGh(() => ({}));
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec });

    expect(client.fastForwardBranch("scout-state", "next1")).toBe("updated");
    expect(calls).toEqual([
      [
        ...prefix,
        "repos/dmprav/merit/git/refs/heads/scout-state",
        "-X",
        "PATCH",
        "-f",
        "sha=next1",
        "-F",
        "force=false",
      ],
    ]);
  });

  test.each([
    ["identical", true],
    ["ahead", true],
    ["behind", false],
    ["diverged", false],
  ])(
    "answers whether a commit is in another's history: compare status %s is %s",
    (status, held) => {
      const { calls, exec } = fakeGh(() => ({ status }));
      const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec });

      expect(client.isAncestor({ ancestor: "mine1", descendant: "head1" })).toBe(held);
      expect(calls).toEqual([[...prefix, "repos/dmprav/merit/compare/mine1...head1"]]);
    },
  );

  test("rethrows a 422 that is not a ref race, such as a validation failure", () => {
    const invalid = failingGh(422, "Validation Failed");
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec: invalid.exec });
    expect(() => client.fastForwardBranch("scout-state", "next1")).toThrow(/Command failed/);
    expect(() => client.createBranch("scout-state", "next1")).toThrow(/Command failed/);
  });

  test("reports a refused fast-forward or an existing branch, and rethrows other failures", () => {
    const refused = failingGh(422, "Update is not a fast forward");
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec: refused.exec });
    expect(client.fastForwardBranch("scout-state", "next1")).toBe("rejected");
    expect(() => client.createBranch("scout-state", "next1")).toThrow(/Command failed/);
    const exists = failingGh(422, "Reference already exists");
    const created = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec: exists.exec });
    expect(created.createBranch("scout-state", "next1")).toBe("exists");
    expect(() => created.fastForwardBranch("scout-state", "next1")).toThrow(/Command failed/);
    expect(exists.calls[0]).toEqual([
      ...prefix,
      "repos/dmprav/merit/git/refs",
      "-X",
      "POST",
      "-f",
      "ref=refs/heads/scout-state",
      "-f",
      "sha=next1",
    ]);

    const broken = createGitHubGitDataClient({
      repoRoot: "/repo",
      repo,
      exec: failingGh(500, "Server Error").exec,
    });
    expect(() => broken.fastForwardBranch("scout-state", "next1")).toThrow(/Command failed/);
    expect(() => broken.createBranch("scout-state", "next1")).toThrow(/Command failed/);
  });

  test("sends every operation as a gh api REST request", () => {
    const { calls, exec } = fakeGh(() => ({
      sha: "s",
      object: { sha: "s" },
      encoding: "base64",
      content: "",
    }));
    const client = createGitHubGitDataClient({ repoRoot: "/repo", repo, exec });
    client.getBranchHead("scout-state");
    client.readFileAtCommit({ path: "scout-state.json", commitSha: "s" });
    client.createCommitWithFile({
      path: "scout-state.json",
      content: "{}",
      message: "m",
      parent: "s",
    });
    client.createBranch("scout-state", "s");
    client.fastForwardBranch("scout-state", "s");
    for (const args of calls) {
      expect(args.slice(0, 3)).toEqual(prefix);
      expect(endpointOf(args)).toMatch(/^repos\/dmprav\/merit\//);
    }
  });
});

describe("GitHub transport guard", () => {
  const agentsDirectory = fileURLToPath(new URL(".", import.meta.url));
  const githubCallers = [
    "github.ts",
    "proposal.ts",
    "queue.ts",
    "scout.ts",
    ...readdirSync(join(agentsDirectory, "scout"))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => `scout/${file}`),
  ];

  const sourceOf = (file: string) => readFileSync(join(agentsDirectory, file), "utf8");

  test("keeps gh behind github.ts and forbids GraphQL or gh issue, pr, and repo commands", () => {
    expect(githubCallers).toContain("scout/commands.ts");
    for (const file of githubCallers) {
      const source = sourceOf(file);
      expect(source, file).not.toMatch(/\(\s*"gh",\s*\[\s*"(?:pr|issue|repo)"/);
      expect(source, file).not.toMatch(/["'`]graphql["'`/]/);
      if (file !== "github.ts") {
        expect(source, file).not.toMatch(/["']gh["']/);
      }
    }
    expect(sourceOf("github.ts")).not.toMatch(/\bexec\(\[\s*(?!"api")/);
  });
});
