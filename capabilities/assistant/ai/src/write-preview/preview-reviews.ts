import type { AssistantDependency, AssistantPreview } from "@merit/assistant/tools";

import { activeAssignment } from "../authority";
import type { ToolInput } from "../tool-types";
import {
  recordValue,
  bindRevision,
  PreviewProblem,
  readContact,
  target,
  type PreviewContext,
} from "./preview-records";

const reviewRequest = async (
  { ops, actor, workspaceSlug }: PreviewContext,
  applicationId: string,
  requestId: string,
) =>
  recordValue(
    await ops.applicationRecords.readReviewRequest(actor, {
      workspaceSlug,
      applicationId,
      requestId,
    }),
  );

export const managerAssignmentPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  input: ToolInput<"manage_reviewer_assignment">,
) => {
  const { applicationId, assignmentId } = input;
  const { ops, actor, workspaceSlug } = ctx;
  const found = await ops.managerAssignments.forApplication(actor, {
    workspaceSlug,
    publicId: applicationId,
  });
  if (found.status !== "ok") {
    throw new PreviewProblem(found.status);
  }
  const assignment = found.value.find((row) => row.id === assignmentId);
  if (!assignment) {
    throw new PreviewProblem("not_found");
  }
  preview.targets.push(
    target("assignment", assignment.id, assignment.reviewer, assignment.revision),
  );
  bindRevision(ctx, preview, "expectedRevision", input.expectedRevision, assignment.revision);
  if (input.action === "resend") {
    preview.effects.push(`Send invitation email to ${assignment.email}.`);
  }
  if (input.action === "retry_notification") {
    if (assignment.notification !== "failed") {
      throw new PreviewProblem("conflict");
    }
    preview.effects.push(`Retry submission email to ${assignment.managerEmail}.`);
  }
  if (input.action !== "resend" && input.action !== "retry_notification") {
    const request = await reviewRequest(ctx, applicationId, assignment.requestId);
    preview.targets.push(
      target("review_request", assignment.requestId, assignment.reviewer, request.fingerprint),
    );
  }
};

const ownAssignment = async (
  { ops, actor, workspaceSlug }: PreviewContext,
  assignmentId: string,
) => {
  const page = await ops.reviewer.read(actor, { workspaceSlug, assignmentId });
  if (page.status !== "ok" || page.value.assignment.workspaceSlug !== workspaceSlug) {
    throw new PreviewProblem("not_found");
  }
  return page.value;
};

const assignmentDependency = (
  assignment: { id: string; status: string },
  evidence: boolean,
): AssistantDependency => ({
  kind: "assignment",
  assignmentId: assignment.id,
  evidence,
  ...(activeAssignment(assignment.status) && { active: true }),
});

const respondToReview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  dependencies: AssistantDependency[],
  { assignmentId, expectedRevision, action }: ToolInput<"respond_to_review">,
) => {
  const { assignment } = await ownAssignment(ctx, assignmentId);
  dependencies.push(assignmentDependency(assignment, false));
  bindRevision(ctx, preview, "expectedRevision", expectedRevision, assignment.revision);
  if (action === "decline") {
    preview.targets.push(
      target(
        "review_request",
        assignment.requestId,
        assignment.applicationTitle,
        `assignment revision ${assignment.revision}`,
      ),
    );
    preview.effects.push(
      "Cancel the linked review request and update the application's review revision.",
    );
  }
  preview.targets.push(
    target("assignment", assignmentId, assignment.applicationTitle, assignment.revision),
  );
};

const reviewerDraft =
  (submit: boolean) =>
  async (
    ctx: PreviewContext,
    preview: AssistantPreview,
    dependencies: AssistantDependency[],
    {
      assignmentId,
      expectedDraftRevision,
    }: ToolInput<"save_reviewer_draft" | "submit_reviewer_assessment">,
  ) => {
    const { assignment, draft, material, assessment } = await ownAssignment(ctx, assignmentId);
    if (!draft || !material) {
      throw new PreviewProblem("forbidden");
    }
    dependencies.push(assignmentDependency(assignment, true));
    bindRevision(ctx, preview, "expectedDraftRevision", expectedDraftRevision, draft.revision);
    preview.targets.push(
      target("reviewer_draft", assignmentId, assignment.applicationTitle, draft.revision),
      target("assignment", assignmentId, assignment.applicationTitle, assignment.revision),
    );
    if (submit) {
      preview.targets.push(
        target(
          "assessment",
          assessment?.id ?? assignmentId,
          assignment.reviewer,
          assessment?.versions.length ?? "new",
        ),
      );
      preview.changes = {
        assessment: draft.content,
        applicationVersion: assignment.applicationVersion,
        criteriaVersion: assignment.criteriaVersion,
        requestId: assignment.requestId,
      };
      preview.effects.push(
        `Share the assessment with the manager. Send notification email to ${assignment.managerEmail} if permitted by the delivery limit.`,
      );
    }
  };

const assignmentPreviews = {
  respond: respondToReview,
  save_draft: reviewerDraft(false),
  submit: reviewerDraft(true),
};

export const assignmentPreview = <Action extends keyof typeof assignmentPreviews>(action: Action) =>
  assignmentPreviews[action];

export const invitationPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, requestId, commandId }: ToolInput<"invite_reviewer">,
) => {
  const { targets, effects } = preview;
  const request = await reviewRequest(ctx, applicationId, requestId);
  const { contactId, status } = request;
  if (status !== "outstanding") {
    throw new PreviewProblem("conflict");
  }
  const contact = await readContact(ctx, contactId);
  if (contact.archived || !contact.email) {
    throw new PreviewProblem("invalid");
  }
  targets.push(
    target("review_request", requestId, contact.name, request.fingerprint),
    target("contact", contactId, contact.name, contact.contactRevision),
  );
  const recipient = contact.email.trim().toLowerCase();
  const workspace = await ctx.ops.readWorkspace(ctx.actor, ctx.workspaceSlug);
  if (!workspace) {
    throw new PreviewProblem("forbidden");
  }
  if (workspace.kind === "demo") {
    preview.deliveryMode = "simulated";
    effects.push(`Simulate an invitation email to ${recipient}. No email will be sent.`);
    return;
  }
  effects.push(`Send invitation email to ${recipient}.`);

  targets.push(target("assignment", commandId, contact.name, "new"));
};

export const withdrawalPreview = async (
  { actor, workspaceSlug, ops }: PreviewContext,
  preview: AssistantPreview,
  { applicationId }: ToolInput<"withdraw_application">,
) => {
  const { requests, assignments } = recordValue(
    await ops.applicationRecords.readWithdrawalReviews(actor, {
      workspaceSlug,
      applicationId,
    }),
  );
  for (const request of requests) {
    preview.targets.push(target("review_request", request.id, request.reviewer, request.revision));
  }
  for (const assignment of assignments) {
    preview.targets.push(
      target("assignment", assignment.id, assignment.reviewer, assignment.revision),
    );
  }
  preview.effects.push("Close every outstanding review request and end access for its reviewers.");
};

const requestTarget = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  applicationId: string,
  requestId: string,
) => {
  const request = await reviewRequest(ctx, applicationId, requestId);
  preview.targets.push(target("review_request", request.id, request.reviewer, request.fingerprint));
};

const assessmentTarget = async (
  { ops, workspaceSlug, actor }: PreviewContext,
  preview: AssistantPreview,
  applicationId: string,
  assessmentId: string,
) => {
  const { reviewer, version } = recordValue(
    await ops.applicationRecords.readAssessmentVersion(actor, {
      workspaceSlug,
      applicationId,
      assessmentId,
    }),
  );
  preview.targets.push(target("assessment", assessmentId, reviewer, version));
  return version;
};

const cancelledAssignment = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  applicationId: string,
  requestId: string,
) => {
  const assigned = await ctx.ops.managerAssignments.forApplication(ctx.actor, {
    workspaceSlug: ctx.workspaceSlug,
    publicId: applicationId,
  });
  if (assigned.status !== "ok") {
    throw new PreviewProblem(assigned.status);
  }
  const assignment = assigned.value.find((row) => row.requestId === requestId);
  if (assignment && activeAssignment(assignment.status)) {
    preview.targets.push(
      target("assignment", assignment.id, assignment.reviewer, assignment.revision),
    );
    preview.effects.push(`End ${assignment.reviewer}'s access to this review assignment.`);
  }
};

export const requestReviewPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, id, replacesId }: ToolInput<"request_review">,
) => {
  preview.targets.push(target("review_request", id, "New review request", "new"));
  if (replacesId) {
    await requestTarget(ctx, preview, applicationId, replacesId);
    await cancelledAssignment(ctx, preview, applicationId, replacesId);
  }
};

export const cancelReviewPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, id }: ToolInput<"cancel_review_request">,
) => {
  await requestTarget(ctx, preview, applicationId, id);
  await cancelledAssignment(ctx, preview, applicationId, id);
};

export const recordAssessmentPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, id, requestId, previousId }: ToolInput<"record_assessment">,
) => {
  preview.targets.push(target("assessment", id, "New assessment", "new"));
  if (requestId) {
    await requestTarget(ctx, preview, applicationId, requestId);
  }
  if (previousId) {
    await assessmentTarget(ctx, preview, applicationId, previousId);
  }
};

export const correctAssessmentPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, id, expectedAssessmentVersion }: ToolInput<"correct_assessment">,
) => {
  const version = await assessmentTarget(ctx, preview, applicationId, id);
  bindRevision(ctx, preview, "expectedAssessmentVersion", expectedAssessmentVersion, version);
};

export const recommendationPreview = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  { applicationId, expectedCurrentAssessment }: ToolInput<"save_recommendation">,
) => {
  if (expectedCurrentAssessment) {
    const version = await assessmentTarget(
      ctx,
      preview,
      applicationId,
      expectedCurrentAssessment.id,
    );
    if (expectedCurrentAssessment.version !== version) {
      throw new PreviewProblem("conflict");
    }
  }
};

/**
 * A run sends material to the model provider and saves a new record; the person approves both. The
 * approved action carries the identity of its run. Retrying the action repeats it, so a review that
 * already saved is returned, never run and saved a second time. The model never chooses it: one
 * copied from an earlier action would return that action's review.
 */
export const aiReviewPreview = (ctx: PreviewContext, preview: AssistantPreview) => {
  const provider = ctx.ops.reviews.aiReviewProvider;
  if (!provider) {
    throw new PreviewProblem("provider_unconfigured");
  }
  preview.effects.push(
    `Sends this application's entered fields and the round's criteria to ${provider.provider} (${provider.model}). Attached PDFs and their filenames stay in Merit.`,
    "Saves a new AI review.",
  );
};
