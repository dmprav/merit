/** Audit action names Recommendations records. Stored events keep their names, so a value
 * never changes once released. */
export const recommendationAuditActions = {
  recorded: "recommendation.recorded",
} as const;

export type RecommendationAuditAction =
  (typeof recommendationAuditActions)[keyof typeof recommendationAuditActions];
