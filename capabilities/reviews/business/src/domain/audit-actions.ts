/** Audit action names Reviews records. Stored events keep their names, so a value never
 * changes once released. */
export const reviewAuditActions = {
  requestCreated: "review_request.created",
  requestCancelled: "review_request.cancelled",
  reviewerInvited: "review_assignment.invited",
  invitationRenewed: "review_assignment.invitation_renewed",
  reviewerAccepted: "review_assignment.accepted",
  reviewerDeclined: "review_assignment.declined",
  reviewerWithdrawn: "review_assignment.withdrawn",
  conflictReported: "review_assignment.conflict_reported",
  conflictCleared: "review_assignment.conflict_cleared",
  accessEnded: "review_assignment.access_ended",
  reviewerReinstated: "review_assignment.reinstated",
  assessmentRecorded: "assessment.recorded",
  assessmentCorrected: "assessment.corrected",
  assessmentSubmitted: "assessment.submitted",
  assessmentAmended: "assessment.amended",
  aiReviewRecorded: "ai_review.recorded",
} as const;

export type ReviewAuditAction = (typeof reviewAuditActions)[keyof typeof reviewAuditActions];
