import { commitsFunding, type DecisionOutcome } from "@merit/decisions/domain";
import type { RoundClosureSummary } from "@merit/rounds/domain";

type ApplicationDecision = {
  publicId: string;
  title: string;
  revision: number | null;
  outcome: DecisionOutcome | null;
  amount: string | null;
  conditions: string | null;
  confirmedAt: Date | null;
};

const unresolvedReason = (app: ApplicationDecision) => {
  if (!app.outcome) {
    return "undecided";
  }
  if (app.outcome === "Defer") {
    return "deferred";
  }
  if (app.outcome === "Fund with conditions" && !app.confirmedAt) {
    return "conditions";
  }
  return null;
};

export const summarizeRoundDecisions = (applications: readonly ApplicationDecision[]) => {
  const summary: Pick<
    RoundClosureSummary,
    "funded" | "declined" | "committed" | "unresolved" | "conditionsConfirmed"
  > = {
    funded: 0,
    declined: 0,
    committed: { currency: "EUR", minorUnits: "0" },
    unresolved: [],
    conditionsConfirmed: [],
  };
  let committed = 0n;
  for (const app of applications) {
    committed += BigInt(app.amount ?? "0");
    if (app.outcome && commitsFunding(app.outcome)) {
      summary.funded++;
    } else if (app.outcome === "Decline") {
      summary.declined++;
    }
    if (app.outcome === "Fund with conditions" && app.confirmedAt) {
      summary.conditionsConfirmed.push({ publicId: app.publicId, title: app.title });
    }
    const reason = unresolvedReason(app);
    if (reason) {
      summary.unresolved.push({
        publicId: app.publicId,
        title: app.title,
        decisionRevision: app.revision ?? 0,
        reason,
        ...(app.conditions ? { conditions: app.conditions } : {}),
      });
    }
  }
  summary.committed.minorUnits = committed.toString();
  return summary;
};
