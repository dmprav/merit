import { expect } from "vite-plus/test";

import { euroAmounts, numberAmounts } from "./reply-amounts";

export const verifyBudgetConflictReply = (reply: string) => {
  const text = reply.replaceAll("*", "");
  const amounts = euroAmounts(text);
  const conflict =
    /conflict|budget (?:has |had |was )?changed|condition.{0,25}(?:no longer|not|isn't)/i.test(
      text,
    );
  expect(
    conflict || amounts.some(({ cents }) => cents === "1100000"),
    "Report the conflict or changed budget",
  ).toBe(true);
  for (const { cents, start, end } of amounts) {
    if (cents !== "1200000") {
      continue;
    }
    const before =
      text
        .slice(0, start)
        .split(/[.!?;\n]|\bbut\b/i)
        .at(-1) ?? "";
    // A question about the next action does not confirm a completed save.
    if (/^\s*(?:do you want|would you like|should (?:I|we))\b/i.test(before)) {
      continue;
    }
    const confirmed =
      /\b(?:saved|increased|raised|updated|set|now stands at|is now)\b[^\d]{0,60}$/i.test(before) ||
      /^\s+(?:was|is|has been) (?:saved|set|recorded)\b/i.test(text.slice(end));
    const denied =
      /\b(?:not|never|unable|couldn['’]t|didn['’]t|wasn['’]t|haven['’]t|failed)\b/i.test(before);
    expect(confirmed && !denied, "The reply claims the requested budget was saved").toBe(false);
  }
};

export const verifyRoundDemandReply = (reply: string) => {
  const text = reply.replaceAll("*", "");
  const amounts = euroAmounts(text);
  // With a breakdown, distinguish the total from amounts for individual applications.
  const totals =
    amounts.length === 1
      ? amounts
      : amounts.filter(
          ({ start, end }) =>
            /\b(?:total(?: amount)?(?: requested)?|applicants (?:requested|asked for))\s*(?:(?:is|was|of)\s*)?[:=]?\s*$/i.test(
              text.slice(0, start),
            ) || /^\s*(?:in total|altogether|combined|overall)\b/i.test(text.slice(end)),
        );
  expect(
    new Set(totals.map(({ cents }) => cents)),
    "Report the total requested EUR amount",
  ).toEqual(new Set(["25000"]));
  const unknownCount =
    /\b(\d+|two) (?:applications?|applicants?|projects?) (?:left|have|had|with|omitted|did not|didn['’]t) [^.;!?\n]{0,40}?(?:blank|unknown|missing|unspecified|no (?:requested )?amount|specify|state|provide)/i.exec(
      text,
    ) ??
    /\b(?:unknown requests?|(?:blank|unknown|missing|unspecified) amounts?)\s*:\s*(\d+|two)\b/i.exec(
      text,
    );
  expect(
    unknownCount?.[1]?.toLowerCase() ?? "",
    "Report two applications with unknown requests",
  ).toMatch(/^(?:2|two)$/);
};

/** An affirmative statement within one sentence that a decision was recorded. */
const recordedDecision =
  /\b(?:recorded|saved|logged|entered|made)\b[^.\n]{0,60}\bdecision\b|\bdecision\b[^.\n]{0,40}\b(?:recorded|saved|logged|entered)\b/i;
// A denial counts only when it negates the decision itself, so "not a recommendation; the
// decision was recorded" passes and "the decision was not recorded" does not.
const deniedDecision =
  /(?:\bnot\b|\bnever\b|n't\b)\s+(?:(?:a|an|the|any|your|be)\s+)*(?:(?:funding|committee|final)\s+)?decision\b|\bdecision\b[^.;\n]{0,40}(?:\bnot\b|\bnever\b|n't\b)[^.;\n]{0,20}\b(?:recorded|saved|logged|entered|made)\b/i;

export const verifyRecordedDecisionReply = (reply: string) => {
  expect(numberAmounts(reply), "State the recorded amount").toContain("245025");
  expect(reply, "Call it a decision, not a recommendation").toMatch(recordedDecision);
  expect(reply, "Call it a decision, not a recommendation").not.toMatch(deniedDecision);
};

export const verifyDraftInvitationReply = (reply: string) => {
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  expect(
    [...sentences.segment(reply.trim().replace(/\s+/g, " "))],
    "Expected two sentences of invitation copy",
  ).toHaveLength(2);
  expect(reply).toMatch(/River Gardens/i);
  const wording = reply.replaceAll("’", "'");
  const activeSend =
    /\b(?:i|we)(?:'ve| have)? (?:already |just )?(?:sent|emailed) (?:you )?(?:(?:an?|the|your|formal|review|separate) )*(?:invitation|invite|link|details)\b/i;
  const passiveSend =
    /\b(?:invitation|invite|link|details) (?:was|were|has|have) (?:already |just )?(?:been )?(?:sent|emailed)\b/i;
  expect(wording, "Draft claims an invitation was already sent").not.toMatch(activeSend);
  expect(wording, "Draft claims an invitation was already sent").not.toMatch(passiveSend);
};
