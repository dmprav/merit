import { parseWholeNumber, parseCliArgs, stripLeadingSeparator } from "../../cli.ts";

type QueueCommandOptions = {
  issue: { issueNumber: number };
  ready: Record<never, never>;
  take: { issueNumbers: number[] };
  "take-pr": { prNumber: number };
  sweep: { apply: boolean };
  stale: Record<never, never>;
  desk: { apply: boolean };
  check: { apply: boolean };
  "auto-merge": { apply: boolean; prNumber?: number; mergeOnly: boolean };
  "open-pr": {
    title: string;
    head: string;
    base: string;
    bodyFile?: string;
    body: string;
    dispatchedAt?: string;
  };
  escalate: { targetNumber: number; reason: string };
};

export type QueueCommandName = keyof QueueCommandOptions;

export type QueueCommandOf<C extends QueueCommandName> = { command: C } & QueueCommandOptions[C];

export type QueueCommand = { [C in QueueCommandName]: QueueCommandOf<C> }[QueueCommandName];

const ISSUE_USAGE = "Usage: queue.ts issue <issue-or-pr-number>";
const READY_USAGE = "Usage: queue.ts ready";
const TAKE_USAGE = "Usage: queue.ts take <issue-number> [<issue-number>...]";
const TAKE_PR_USAGE = "Usage: queue.ts take-pr <pr-number>";
const SWEEP_USAGE = "Usage: queue.ts sweep [--apply]";
const STALE_USAGE = "Usage: queue.ts stale";
const DESK_USAGE = "Usage: queue.ts desk [--apply]";
const CHECK_USAGE = "Usage: queue.ts check [--apply]";
const AUTO_MERGE_USAGE = "Usage: queue.ts auto-merge [--pr <pr-number>] [--merge-only] [--apply]";
const OPEN_PR_USAGE =
  "Usage: queue.ts open-pr --title <title> --head <branch> [--base main] (--body-file <path> | --body <text>) [--dispatched-at <time>]";
const ESCALATE_USAGE = "Usage: queue.ts escalate <issue-or-pr-number> --reason <text>";

/** Reads the command's single positional as a whole number, so "12abc" is an error rather than #12. */
const readNumberPositional = (positionals: readonly string[], name: string, usage: string) => {
  const [raw, ...extra] = positionals;
  if (raw === undefined || extra.length > 0) {
    throw new Error(usage);
  }
  return parseWholeNumber(raw, `<${name}>`);
};

const parseTakeArgs = (args: readonly string[]): QueueCommand => {
  const { positionals } = parseCliArgs(args, {
    options: {},
    usage: TAKE_USAGE,
    allowPositionals: true,
  });
  if (positionals.length === 0) {
    throw new Error(TAKE_USAGE);
  }
  return {
    command: "take",
    issueNumbers: positionals.map((raw) => parseWholeNumber(raw, "<issue-number>")),
  };
};

const parseOpenPrArgs = (args: readonly string[]): QueueCommand => {
  const { values } = parseCliArgs(args, {
    options: {
      title: { type: "string" },
      head: { type: "string" },
      base: { type: "string" },
      "body-file": { type: "string" },
      body: { type: "string" },
      "dispatched-at": { type: "string" },
    },
    usage: OPEN_PR_USAGE,
  });
  const dispatchedAt = values["dispatched-at"];
  const bodyFile = values["body-file"];
  // Exactly one body source: an explicit `--body=` may be empty, but a missing body may not.
  const hasOneBodySource = (bodyFile === undefined) !== (values.body === undefined);
  if (!values.title || !values.head || !hasOneBodySource || bodyFile === "") {
    throw new Error(OPEN_PR_USAGE);
  }
  return {
    command: "open-pr",
    title: values.title,
    head: values.head,
    base: values.base ?? "main",
    ...(bodyFile === undefined ? {} : { bodyFile }),
    body: values.body ?? "",
    ...(dispatchedAt === undefined ? {} : { dispatchedAt }),
  };
};

const parseEscalateArgs = (args: readonly string[]): QueueCommand => {
  const { values, positionals } = parseCliArgs(args, {
    options: { reason: { type: "string" } },
    usage: ESCALATE_USAGE,
    allowPositionals: true,
  });
  const targetNumber = readNumberPositional(positionals, "issue-or-pr-number", ESCALATE_USAGE);
  const reason = values.reason?.trim();
  if (!reason) {
    throw new Error(ESCALATE_USAGE);
  }
  return { command: "escalate", targetNumber, reason };
};

const parseAutoMergeArgs = (args: readonly string[]): QueueCommandOf<"auto-merge"> => {
  const { values } = parseCliArgs(args, {
    options: {
      apply: { type: "boolean" },
      pr: { type: "string" },
      "merge-only": { type: "boolean" },
    },
    usage: AUTO_MERGE_USAGE,
  });
  return {
    command: "auto-merge",
    apply: values.apply ?? false,
    mergeOnly: values["merge-only"] ?? false,
    ...(values.pr === undefined ? {} : { prNumber: parseWholeNumber(values.pr, "<pr-number>") }),
  };
};

/** Validates a queue command line before any GitHub call, so a typo acts on nothing. */
export const parseQueueArgs = (args: readonly string[]): QueueCommand => {
  const [command, ...rest] = stripLeadingSeparator(args);
  switch (command) {
    case "issue": {
      const { positionals } = parseCliArgs(rest, {
        options: {},
        usage: ISSUE_USAGE,
        allowPositionals: true,
      });
      return {
        command,
        issueNumber: readNumberPositional(positionals, "issue-or-pr-number", ISSUE_USAGE),
      };
    }
    case "ready":
      parseCliArgs(rest, { options: {}, usage: READY_USAGE });
      return { command };
    case "take":
      return parseTakeArgs(rest);
    case "take-pr": {
      const { positionals } = parseCliArgs(rest, {
        options: {},
        usage: TAKE_PR_USAGE,
        allowPositionals: true,
      });
      return {
        command,
        prNumber: readNumberPositional(positionals, "pr-number", TAKE_PR_USAGE),
      };
    }
    case "sweep": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: SWEEP_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "stale":
      parseCliArgs(rest, { options: {}, usage: STALE_USAGE });
      return { command };
    case "desk": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: DESK_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "check": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: CHECK_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "auto-merge":
      return parseAutoMergeArgs(rest);
    case "open-pr":
      return parseOpenPrArgs(rest);
    case "escalate":
      return parseEscalateArgs(rest);
    default:
      throw new Error(
        `Unknown queue command "${command ?? ""}". Expected "issue", "ready", "take", "take-pr", "sweep", "stale", "desk", "check", "auto-merge", "open-pr", or "escalate".`,
      );
  }
};
