import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { ChangedFile } from "../../verification/verification-record.ts";
import type { GitHubRestClient, IssueComment } from "../github.ts";
import { DISPATCH_TIMEOUT_HOURS } from "./dispatch-state.ts";
import { hoursAgo, dispatchComment } from "./fixtures/repository.ts";
import { openAgentPr, reviewLabelFor } from "./open-pr.ts";

describe("review label", () => {
  test.each([
    { name: "a docs page", paths: ["docs/guides/testing.md"], label: "agent:skim" },
    {
      name: "tests in one slice",
      paths: ["capabilities/reviews/business/src/a.test.ts"],
      label: "agent:skim",
    },
    {
      name: "production code",
      paths: ["capabilities/reviews/business/src/a.ts"],
      label: "agent:read",
    },
    {
      name: "tests in another slice",
      paths: ["capabilities/grants/business/src/b.test.ts"],
      label: "agent:skim",
    },
    // Each test alone is Tier 1 and unprotected, so only the cross-slice rule makes this read.
    {
      name: "tests across slices",
      paths: [
        "capabilities/reviews/business/src/a.test.ts",
        "capabilities/grants/business/src/b.test.ts",
      ],
      label: "agent:read",
    },
    // A README is a Tier 1 doc, but under tooling/agents/ it is a protected path.
    {
      name: "a Tier 1 doc under a protected path",
      paths: ["tooling/agents/README.md"],
      label: "agent:read",
    },
    {
      name: "a docs page beside a protected file",
      paths: ["docs/guides/testing.md", ".github/workflows/verify.yml"],
      label: "agent:read",
    },
  ])("labels $name $label", ({ paths, label }) => {
    expect(reviewLabelFor(paths)).toBe(label);
  });
});

describe("openAgentPr", () => {
  /** The dispatch the session noted when it started: an hour ago. */
  const DISPATCHED_AT = hoursAgo(1);

  const fakePullClient = ({
    existing = null,
    existingLabels = [] as string[],
    existingBody = "Closes #130",
    failLabel = false,
    issue = {},
  }: {
    existing?: { number: number; url: string; headRefName: string } | null;
    existingLabels?: string[];
    existingBody?: string;
    failLabel?: boolean;
    issue?: { state?: string; labels?: string[]; comments?: IssueComment[] };
  } = {}) => {
    const {
      state = "open",
      labels = [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
      comments = [dispatchComment(1)],
    } = issue;
    const created: Array<{ title: string; head: string; base: string; body: string }> = [];
    const calls: string[] = [];
    const client = {
      findOpenPull: () => existing,
      createPull: (pull: { title: string; head: string; base: string; body: string }) => {
        created.push(pull);
        return { number: 301, url: "https://github.com/pr/301", headRefName: pull.head };
      },
      addLabels: (number: number, labels: readonly string[]) => {
        if (failLabel) {
          throw new Error("label failed");
        }
        calls.push(`label ${number} ${labels.join(",")}`);
      },
      removeLabel: (number: number, label: string) => {
        calls.push(`unlabel ${number} ${label}`);
      },
      getPull: () =>
        ({ labels: existingLabels, body: existingBody }) as ReturnType<GitHubRestClient["getPull"]>,
      getIssue: (number: number) => ({
        number,
        state,
        title: "T",
        body: "",
        labels,
        commentCount: comments.length,
        isPullRequest: false,
        createdAt: hoursAgo(0),
        closedAt: null,
        mergedAt: null,
      }),
      listIssueComments: () => comments,
    };
    return { client, created, calls };
  };

  const pullRequest = {
    title: "fix: guard",
    head: "claude/issue-130",
    base: "main",
    body: "Closes #130",
  };
  /** What a session that still owns the issue passes. */
  const owned = { ...pullRequest, dispatchedAt: DISPATCHED_AT };
  const docsChange: ChangedFile[] = [{ status: "modified", path: "docs/guides/testing.md" }];
  const codeChange: ChangedFile[] = [{ status: "modified", path: "app/src/main.ts" }];

  test("creates a pull request labeled agent:pr and agent:skim for a Tier 1 diff", () => {
    const { client, created, calls } = fakePullClient();

    expect(openAgentPr(client, owned, docsChange, () => {})).toEqual({
      status: "created",
      number: 301,
      url: "https://github.com/pr/301",
      headRefName: "claude/issue-130",
      reviewLabel: "agent:skim",
    });
    expect(created).toEqual([pullRequest]);
    expect(calls).toEqual(["label 301 agent:pr,agent:skim", "label 130 agent:in-progress"]);
  });

  test("labels everything else agent:read", () => {
    const { client, calls } = fakePullClient();

    expect(openAgentPr(client, owned, codeChange, () => {}).reviewLabel).toBe("agent:read");
    expect(calls).toEqual(["label 301 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("labels a diff that touches a protected path agent:read even when it is only docs", () => {
    const { client, calls } = fakePullClient();

    openAgentPr(
      client,
      owned,
      [{ status: "modified", path: "tooling/agents/README.md" }],
      () => {},
    );
    expect(calls).toEqual(["label 301 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("requires the body to close an issue, before opening anything", () => {
    const { client, created } = fakePullClient();

    expect(() =>
      openAgentPr(client, { ...pullRequest, body: "Relates to #130" }, docsChange, () => {}),
    ).toThrow("Closes #<issue-number>");
    expect(created).toEqual([]);
  });

  test("requires the body to close only its own issue, before opening anything", () => {
    const { client, created } = fakePullClient();

    expect(() =>
      openAgentPr(client, { ...owned, body: "Closes #130\nCloses #131" }, docsChange, () => {}),
    ).toThrow("exactly one issue");
    expect(created).toEqual([]);
  });

  test("refuses a diff that modifies or deletes an applied migration, but not a new one", () => {
    for (const status of ["modified", "deleted"] as const) {
      const { client, created } = fakePullClient();
      expect(() =>
        openAgentPr(
          client,
          owned,
          [{ status, path: "foundation/db/database/migrations/0000_initial.sql" }],
          () => {},
        ),
      ).toThrow("never modify or delete an applied SQL migration");
      expect(created).toEqual([]);
    }

    const { client } = fakePullClient();
    expect(
      openAgentPr(
        client,
        owned,
        [{ status: "added", path: "foundation/db/database/migrations/0099_new.sql" }],
        () => {},
      ).reviewLabel,
    ).toBe("agent:read");
  });

  test("reuses the open pull request and swaps a review label its diff no longer earns", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client, created, calls } = fakePullClient({
      existing,
      existingLabels: ["agent:pr", "agent:skim"],
    });

    expect(openAgentPr(client, owned, codeChange, () => {})).toEqual({
      status: "reused",
      ...existing,
      reviewLabel: "agent:read",
    });
    expect(created).toEqual([]);
    expect(calls).toEqual([
      "label 299 agent:pr,agent:read",
      "label 130 agent:in-progress",
      "unlabel 299 agent:skim",
    ]);
  });

  test("does not let the pull request's own verification record change its review label", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client } = fakePullClient({ existing, existingLabels: ["agent:pr", "agent:skim"] });

    const withRecord = (path: string): ChangedFile[] => [...docsChange, { status: "added", path }];

    expect(
      openAgentPr(client, owned, withRecord("verifications/299.md"), () => {}).reviewLabel,
    ).toBe("agent:skim");
    expect(
      openAgentPr(client, owned, withRecord("verifications/298.md"), () => {}).reviewLabel,
    ).toBe("agent:read");
  });

  test("keeps a reused pull request's matching review label without removing anything", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client, calls } = fakePullClient({
      existing,
      existingLabels: ["agent:pr", "agent:read"],
    });

    openAgentPr(client, owned, codeChange, () => {});
    expect(calls).toEqual(["label 299 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("refuses to reuse an open pull request that closes a different issue, before any write", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    for (const existingBody of ["Closes #131", "No link", "Closes #130\nCloses #131"]) {
      const { client, created, calls } = fakePullClient({
        existing,
        existingLabels: ["agent:pr", "agent:skim"],
        existingBody,
      });

      expect(() => openAgentPr(client, owned, codeChange, () => {})).toThrow(
        "Refusing to reuse pull request #299: its body does not close exactly #130",
      );
      expect(created).toEqual([]);
      expect(calls).toEqual([]);
    }
  });

  test("creates the pull request when a rival take's losing marker came after this dispatch", () => {
    const { client, created } = fakePullClient({
      issue: { comments: [dispatchComment(1), dispatchComment(0.9)] },
    });

    expect(openAgentPr(client, owned, docsChange, () => {}).status).toBe("created");
    expect(created).toHaveLength(1);
  });

  test("reuses an open pull request without a noted dispatch, as a takeover session reruns it", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client } = fakePullClient({ existing, issue: { labels: [], comments: [] } });

    expect(openAgentPr(client, pullRequest, codeChange, () => {}).status).toBe("reused");
  });

  test.each([
    { name: "without a noted dispatch", pull: pullRequest, issue: {}, error: "--dispatched-at" },
    {
      name: "after the issue was released and dispatched again",
      pull: { ...pullRequest, dispatchedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 1) },
      issue: { comments: [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1), dispatchComment(0.5)] },
      error: "no longer this session's",
    },
    {
      name: "after the dispatch was released",
      pull: owned,
      issue: { labels: [AGENT_LABELS.ready] },
      error: "no longer this session's",
    },
    {
      name: "for a closed issue",
      pull: owned,
      issue: { state: "closed" },
      error: "no longer this session's",
    },
  ])("refuses to create a pull request $name, before any write", ({ pull, issue, error }) => {
    const { client, created, calls } = fakePullClient({ issue });

    expect(() => openAgentPr(client, pull, docsChange, () => {})).toThrow(error);
    expect(created).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("reports an unlabeled pull request before rethrowing the labeling failure", () => {
    const warnings: string[] = [];
    const { client } = fakePullClient({ failLabel: true });

    expect(() => openAgentPr(client, owned, docsChange, (line) => warnings.push(line))).toThrow(
      "label failed",
    );
    expect(warnings.map((line): unknown => JSON.parse(line))).toEqual([
      {
        status: "created_unlabeled",
        number: 301,
        url: "https://github.com/pr/301",
        headRefName: "claude/issue-130",
      },
    ]);
  });
});
