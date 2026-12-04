import type { PilotPr } from "./desk.ts";

/** Merged `agent:skim` pull requests the auto-merge gate needs before it can pass or fail. */
const GATE_MIN_SKIM_PRS = 10;

type MeasureResult = "pass" | "fail" | "not enough data" | "tracked";

export type DeskMeasure = {
  id:
    | "yield"
    | "touches-skim"
    | "touches-read"
    | "substance"
    | "bad-merges"
    | "auto-merge-gate"
    | "net-production"
    | "test-ratio"
    | "skipped-findings";
  name: string;
  value: string;
  threshold: string;
  result: MeasureResult;
};

const percent = (part: number, whole: number): string => `${Math.round((part / whole) * 100)}%`;

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const roundedMean = (values: readonly number[]): string => String(Number(mean(values).toFixed(2)));

const resultOf = (passed: boolean): MeasureResult => (passed ? "pass" : "fail");

const touchMeasure = (
  merged: readonly PilotPr[],
  {
    id,
    name,
    kind,
    limit,
  }: { id: DeskMeasure["id"]; name: string; kind: PilotPr["kind"]; limit: number },
): DeskMeasure => {
  const touches = merged
    .filter((pr) => pr.kind === kind && pr.touches !== null)
    .map((pr) => pr.touches ?? 0);
  return touches.length === 0
    ? {
        id,
        name,
        value: `no merged agent:${kind} PRs yet`,
        threshold: `≤ ${limit}`,
        result: "not enough data",
      }
    : {
        id,
        name,
        value: `${roundedMean(touches)} (${touches.length} merged)`,
        threshold: `≤ ${limit}`,
        result: resultOf(mean(touches) <= limit),
      };
};

const yieldMeasure = (prs: readonly PilotPr[]): DeskMeasure => {
  const open = prs.filter((pr) => pr.state === "open").length;
  const merged = prs.filter((pr) => pr.state === "merged").length;
  const closed = merged + prs.filter((pr) => pr.state === "closed").length;
  return closed === 0
    ? {
        id: "yield",
        name: "Yield",
        value: `no closed agent PRs yet (${open} open)`,
        threshold: "≥ 60%",
        result: "not enough data",
      }
    : {
        id: "yield",
        name: "Yield",
        value: `${percent(merged, closed)} (${merged} merged of ${closed} closed; ${open} open)`,
        threshold: "≥ 60%",
        result: resultOf(merged * 5 >= closed * 3),
      };
};

const substanceMeasure = (prs: readonly PilotPr[]): DeskMeasure => {
  const reads = prs.filter((pr) => pr.kind === "read").length;
  return prs.length === 0
    ? {
        id: "substance",
        name: "Substance",
        value: "no agent PRs yet",
        threshold: "≥ 1 in 3",
        result: "not enough data",
      }
    : {
        id: "substance",
        name: "Substance",
        value: `${percent(reads, prs.length)} (${reads} agent:read of ${prs.length} opened)`,
        threshold: "≥ 1 in 3",
        result: resultOf(reads * 3 >= prs.length),
      };
};

const badMergeMeasure = (merged: readonly PilotPr[]): DeskMeasure => {
  const bad = merged.filter((pr) => pr.badMerge).length;
  return {
    id: "bad-merges",
    name: "Bad merges",
    value: merged.length === 0 ? "no merged agent PRs yet" : `${bad} of ${merged.length} merged`,
    threshold: "0",
    result: bad > 0 ? "fail" : merged.length === 0 ? "not enough data" : "pass",
  };
};

const gateMeasure = (merged: readonly PilotPr[]): DeskMeasure => {
  const measured = merged.filter((pr) => pr.kind === "skim" && pr.touches !== null);
  const untouched = measured.filter((pr) => pr.touches === 0).length;
  const enough = measured.length >= GATE_MIN_SKIM_PRS;
  const blockers = [
    ...(merged.some((pr) => pr.badMerge) ? ["a merged agent PR was a bad merge"] : []),
    ...(merged.some((pr) => pr.kind === "skim" && pr.error !== undefined)
      ? ["a merged agent:skim PR could not be read"]
      : []),
  ];
  const ratio =
    measured.length === 0
      ? "no merged agent:skim PRs yet"
      : `${percent(untouched, measured.length)} (${untouched} of ${measured.length} merged agent:skim, untouched)`;
  return {
    id: "auto-merge-gate",
    name: "Auto-merge gate",
    value: enough && blockers.length > 0 ? `${ratio}; blocked: ${blockers.join(", ")}` : ratio,
    threshold: `≥ 90% over ≥ ${GATE_MIN_SKIM_PRS} PRs`,
    result: !enough
      ? "not enough data"
      : resultOf(untouched * 10 >= measured.length * 9 && blockers.length === 0),
  };
};

const tracked = (id: DeskMeasure["id"], name: string, value: string): DeskMeasure => ({
  id,
  name,
  value,
  threshold: "none",
  result: "tracked",
});

/** How much code merged agent PRs keep: net production lines, test-to-production ratio, skipped findings. */
const codeKeptMeasures = (merged: readonly PilotPr[], skippedFindings: number): DeskMeasure[] => {
  const counted = merged.flatMap((pr) => (pr.lines ? [pr.lines] : []));
  const productionAdded = counted.reduce((sum, lines) => sum + lines.productionAdded, 0);
  const testAdded = counted.reduce((sum, lines) => sum + lines.testAdded, 0);
  const none = "no merged agent PRs yet";
  return [
    tracked(
      "net-production",
      "Net production lines per merged PR",
      counted.length === 0
        ? none
        : `${roundedMean(counted.map((lines) => lines.productionAdded - lines.productionRemoved))} (${counted.length} merged)`,
    ),
    tracked(
      "test-ratio",
      "Test lines added per production line added",
      counted.length === 0
        ? none
        : productionAdded === 0
          ? `${testAdded} test lines, no production lines added`
          : `${Number((testAdded / productionAdded).toFixed(2))} (${testAdded} ÷ ${productionAdded})`,
    ),
    tracked("skipped-findings", "Skipped findings (minor, not filed)", String(skippedFindings)),
  ];
};

/** The pilot's measures, each with its value, threshold, and whether it passes. */
export const computeMeasures = (prs: readonly PilotPr[], skippedFindings = 0): DeskMeasure[] => {
  const merged = prs.filter((pr) => pr.state === "merged");
  return [
    yieldMeasure(prs),
    touchMeasure(merged, {
      id: "touches-skim",
      name: "Maintainer touches, skim",
      kind: "skim",
      limit: 0.5,
    }),
    touchMeasure(merged, {
      id: "touches-read",
      name: "Maintainer touches, read",
      kind: "read",
      limit: 2,
    }),
    substanceMeasure(prs),
    badMergeMeasure(merged),
    gateMeasure(merged),
    ...codeKeptMeasures(merged, skippedFindings),
  ];
};
