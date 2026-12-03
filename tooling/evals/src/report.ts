import { z } from "zod";

const caseId = z.string().min(1);

export const MAX_TRIALS = 1000;

export const trialCount = z
  .int()
  .positive()
  .max(MAX_TRIALS, `Trial count must be between 1 and ${MAX_TRIALS}.`);

export const trialIdentity = z.object({ id: caseId, trial: trialCount });

export const reportHeader = z.object({
  startedAt: z.iso.datetime(),
  head: z.string().min(1),
  casesHash: z.hash("sha256"),
  subjectHash: z.hash("sha256"),
  complete: z.boolean(),
  selected: z.array(caseId).nonempty(),
  trials: trialCount,
});

type Trial = z.infer<typeof trialIdentity>;

type TrialPlan = Pick<z.infer<typeof reportHeader>, "selected" | "trials">;

type Progress = TrialPlan & { results: Trial[] };

type Cohort = Progress & { complete: boolean };

const trialKey = ({ id, trial }: Trial) => JSON.stringify([id, trial]);

export const remainingTrials = ({ selected, trials, results }: Progress) => {
  const completed = new Set(results.map(trialKey));
  return selected.flatMap((id) =>
    Array.from({ length: trials }, (_, index) => ({ id, trial: index + 1 })).filter(
      (trial) => !completed.has(trialKey(trial)),
    ),
  );
};

export const validateCohort = ({ selected, trials, results, complete }: Cohort, label: string) => {
  const cases = new Set(selected);
  if (
    cases.size !== selected.length ||
    new Set(results.map(trialKey)).size !== results.length ||
    results.some(({ id, trial }) => !cases.has(id) || trial < 1 || trial > trials) ||
    (complete && results.length !== cases.size * trials)
  ) {
    throw new Error(`Results do not match the report selection and trial count: ${label}`);
  }
};

export const sameTrialPlan = (base: TrialPlan, candidate: TrialPlan) =>
  base.trials === candidate.trials &&
  base.selected.length === candidate.selected.length &&
  base.selected.every((id, index) => id === candidate.selected[index]);

type Status = "passed" | "pending" | "flagged";

export const summarizeTrials = <Result extends Trial>(
  { selected, trials, results }: TrialPlan & { results: Result[] },
  statusOf: (result: Result) => Status,
) => {
  const groups = new Map<string, Result[]>();
  for (const result of results) {
    const group = groups.get(result.id) ?? [];
    group.push(result);
    groups.set(result.id, group);
  }
  const cases = selected.map((id) => {
    const observed = groups.get(id) ?? [];
    const counts = { passed: 0, pending: 0, flagged: 0 };
    for (const result of observed) {
      counts[statusOf(result)]++;
    }
    return { id, ...counts, saved: observed.length };
  });
  return {
    cases,
    passed: cases.reduce((total, item) => total + item.passed, 0),
    pending: cases.reduce((total, item) => total + item.pending, 0),
    flagged: cases.reduce((total, item) => total + item.flagged, 0),
    saved: results.length,
    completeCases: cases.filter(({ saved }) => saved === trials).length,
    allPassed: cases.filter(({ passed }) => passed === trials).length,
  };
};
