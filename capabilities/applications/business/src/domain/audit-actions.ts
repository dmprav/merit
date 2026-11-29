/** Audit action names Applications records, by the intake change that records each. Stored
 * events keep their names, so a value never changes once released. */
export const applicationAuditActions = {
  create: "application.created",
  save_content: "application.material_changed",
  mark_ready: "application.marked_ready",
  revision: "application.revision_recorded",
  correction: "application.correction_recorded",
  delete: "application.deleted",
  withdraw: "application.withdraw",
  reinstate: "application.reinstate",
  start_revision: "application_working_revision.started",
  save_revision: "application_working_revision.updated",
  discard_revision: "application_working_revision.discarded",
  details: "application.summary_changed",
  contact: "application.contact_changed",
} as const;

export type ApplicationAuditAction =
  (typeof applicationAuditActions)[keyof typeof applicationAuditActions];
