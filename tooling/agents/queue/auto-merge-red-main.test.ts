import { expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { applyAutoMerge } from "./auto-merge-apply.ts";
import { agentText, commentAgo, fakeRepository, hoursAgo } from "./fixtures/repository.ts";
import { GITAR_APP_ID, GITAR_CHECK } from "./review-findings.ts";

const checkRuns = (conclusion: string) =>
  ["verify", "agent-policy", GITAR_CHECK].map((name, index) => ({
    id: index + 1,
    name,
    status: "completed",
    conclusion,
    completedAt: hoursAgo(4),
    startedAt: hoursAgo(5),
    appId: name === GITAR_CHECK ? GITAR_APP_ID : 15368,
  }));

const redMainRepository = () => {
  const repository = fakeRepository(
    [
      {
        number: 301,
        isPullRequest: true,
        labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
        comments: [
          commentAgo(
            4,
            "<summary><b>Code Review</b> <kbd>✅ Approved</kbd> <kbd>🟢 Low risk</kbd></summary>",
            { isBot: true, authorLogin: "gitar-bot[bot]", updatedAt: hoursAgo(4) },
          ),
          commentAgo(3, agentText("Ready for review.")),
        ],
      },
    ],
    {
      301: {
        headSha: "sha301",
        committedAt: hoursAgo(5),
        checkRuns: checkRuns("success"),
        files: ["docs/guide.md"],
      },
    },
  );
  const listCommitChecks = repository.client.listCommitChecks;
  repository.client.listCommitChecks = (ref) =>
    ref === "main"
      ? {
          checkRuns: checkRuns("failure").filter(({ name }) => name === "verify"),
          statuses: [],
        }
      : listCommitChecks(ref);
  return repository;
};

// docs/guides/repository-maintenance.md: "A red `main` is fixed before anything else merges."
// #887 holds the hosted runner on a red main; the maintenance check's own merge path must hold too.
test("the maintenance check holds an eligible Tier 1 pull request while verify is red on main", () => {
  const { client, writes } = redMainRepository();

  const notes = applyAutoMerge(client, { apply: true, blockedBy: null });

  expect(notes).toEqual(["auto-merge held #301: verify failed on main"]);
  expect(writes.filter((write) => write.startsWith("auto-merge squash"))).toEqual([]);
});

test("the hosted runner already holds the same pull request", () => {
  const { client, writes } = redMainRepository();

  const notes = applyAutoMerge(client, { apply: true, blockedBy: null, mergeOnly: true });

  expect(notes).toEqual(["auto-merge held #301: verify failed on main"]);
  expect(writes.filter((write) => write.startsWith("auto-merge squash"))).toEqual([]);
});
