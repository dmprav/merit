/** Audit action names Decisions records. Stored events keep their names, so a value never
 * changes once released. */
export const decisionAuditActions = {
  conditionsConfirmed: "decision.conditions_confirmed",
  recorded: "decision.recorded",
  amended: "decision.amended",
} as const;

export type DecisionAuditAction = (typeof decisionAuditActions)[keyof typeof decisionAuditActions];

/** The first version records a decision; every later version amends it. */
export const decisionAuditAction = (revision: number): DecisionAuditAction =>
  revision === 1 ? decisionAuditActions.recorded : decisionAuditActions.amended;
