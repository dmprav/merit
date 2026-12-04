import { describe, expect, test } from "vite-plus/test";

import { parseQueueArgs } from "./arguments.ts";

describe("queue arguments", () => {
  test("parses each command's positionals and options", () => {
    expect(parseQueueArgs(["issue", "130"])).toEqual({ command: "issue", issueNumber: 130 });
    expect(parseQueueArgs(["ready"])).toEqual({ command: "ready" });
    expect(parseQueueArgs(["take-pr", "121"])).toEqual({ command: "take-pr", prNumber: 121 });
    expect(parseQueueArgs(["take", "130", "131"])).toEqual({
      command: "take",
      issueNumbers: [130, 131],
    });
    expect(parseQueueArgs(["sweep"])).toEqual({ command: "sweep", apply: false });
    expect(parseQueueArgs(["sweep", "--apply"])).toEqual({ command: "sweep", apply: true });
    expect(parseQueueArgs(["stale"])).toEqual({ command: "stale" });
    expect(parseQueueArgs(["desk"])).toEqual({ command: "desk", apply: false });
    expect(parseQueueArgs(["desk", "--apply"])).toEqual({ command: "desk", apply: true });
    expect(parseQueueArgs(["escalate", "221", "--reason", " CI is red "])).toEqual({
      command: "escalate",
      targetNumber: 221,
      reason: "CI is red",
    });
  });

  // Number.parseInt("12abc") is 12, so a typo would take or escalate a different issue.
  test.each([
    {
      args: ["issue", "12abc"],
      error: '<issue-or-pr-number> must be a whole number of at least 1 (got "12abc").',
    },
    {
      args: ["take", "130", "1e3"],
      error: '<issue-number> must be a whole number of at least 1 (got "1e3").',
    },
    {
      args: ["escalate", "12.5", "--reason", "stuck"],
      error: '<issue-or-pr-number> must be a whole number of at least 1 (got "12.5").',
    },
  ])("rejects a malformed number in $args", ({ args, error }) => {
    expect(() => parseQueueArgs(args)).toThrow(error);
  });

  // An ignored typo would dispatch or release work the caller did not ask for.
  test.each([
    { args: ["sweep", "--aply"], error: /Unknown option '--aply'/ },
    { args: ["take"], error: /Usage: queue\.ts take/ },
    { args: ["ready", "130"], error: /Unexpected argument/ },
    { args: ["stale", "--apply"], error: /Unknown option '--apply'/ },
    { args: ["desk", "--aply"], error: /Unknown option '--aply'/ },
    { args: ["escalate", "221"], error: /Usage: queue\.ts escalate/ },
    { args: ["open-pr", "--title", "T", "--head", "b"], error: /Usage: queue\.ts open-pr/ },
    {
      args: ["open-pr", "--title", "T", "--head", "b", "--body-file", "pr.md", "--body", "x"],
      error: /Usage: queue\.ts open-pr/,
    },
    ...["next", "claim", "record-shepherd", "threads", "reply-thread", "unknown"].map((name) => ({
      args: [name, "130"],
      error: new RegExp(`Unknown queue command "${name}"`),
    })),
  ])("rejects $args", ({ args, error }) => {
    expect(() => parseQueueArgs(args)).toThrow(error);
  });

  test("parses check with and without --apply", () => {
    expect(parseQueueArgs(["check"])).toEqual({ command: "check", apply: false });
    expect(parseQueueArgs(["check", "--apply"])).toEqual({ command: "check", apply: true });
    expect(() => parseQueueArgs(["check", "--now"])).toThrow(/Usage: queue\.ts check/);
  });

  test("passes the dispatch a session noted to open-pr", () => {
    expect(
      parseQueueArgs(["open-pr", "--title", "T", "--head", "b", "--body=", "--dispatched-at", "x"]),
    ).toMatchObject({ command: "open-pr", dispatchedAt: "x" });
  });

  test("accepts an explicitly empty inline pull request body", () => {
    expect(parseQueueArgs(["open-pr", "--title", "T", "--head", "b", "--body="])).toEqual({
      command: "open-pr",
      title: "T",
      head: "b",
      base: "main",
      body: "",
    });
  });
});
