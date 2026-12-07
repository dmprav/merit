import type { Decision } from "@merit/decisions/domain";

/** An amendment to an example decision: a later version of it, recorded by the same recorder. */
export type ExampleDecisionAmendment = Omit<Decision, "recordedAt" | "applicationVersion">;

type ExampleDecisionVersions = readonly [
  Omit<Decision, "recordedAt">,
  ...ExampleDecisionAmendment[],
];

/** By application: the original decision, then its amendments in the order they were made. */
export type ExampleDecisionHistory = Record<string, ExampleDecisionVersions>;
