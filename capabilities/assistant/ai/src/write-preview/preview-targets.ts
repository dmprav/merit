import type { AssistantDependency, AssistantPreview } from "@merit/assistant/tools";

import type { ToolInput } from "../tool-types";
import {
  recordValue,
  bindRevision,
  PreviewProblem,
  readContact,
  target,
  type PreviewContext,
} from "./preview-records";

const revisionInputs = {
  intakeRevision: "expectedIntakeRevision",
  reviewRevision: "expectedReviewRevision",
  recommendationRevision: "expectedRecommendationRevision",
  decisionRevision: "expectedDecisionRevision",
} as const;

type ApplicationInput = {
  applicationId: string;
  expectedApplicationVersion?: number;
  expectedCriteriaVersion?: number;
} & Partial<Record<(typeof revisionInputs)[keyof typeof revisionInputs], number>>;

type ApplicationChanges<Input extends ApplicationInput> = (
  ctx: PreviewContext,
  preview: AssistantPreview,
  input: Input,
  title: string,
) => void | Promise<void>;

const loadApplication = async (ctx: PreviewContext, applicationId: string) => {
  const loaded = await ctx.ops.grantmaking.readApplication(ctx.actor, {
    workspaceSlug: ctx.workspaceSlug,
    applicationId,
  });
  if (loaded.status !== "ok") {
    throw new PreviewProblem(loaded.status);
  }
  return loaded.application;
};

export const confirmConditions = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  input: ToolInput<"confirm_decision_conditions">,
) => {
  const app = await loadApplication(ctx, input.applicationId);
  const current = app.decision;
  if (app.withdrawn || app.roundEndedAt || current?.decision.outcome !== "Fund with conditions") {
    throw new PreviewProblem("unavailable");
  }
  bindRevision(
    ctx,
    preview,
    "expectedDecisionRevision",
    input.expectedDecisionRevision,
    current.revision,
  );
  preview.targets.push(target("application", app.applicationId, app.title, current.revision));
  preview.changes = { conditionsMet: current.decision.conditions, amount: current.decision.amount };
};

export const application =
  <Input extends ApplicationInput = ApplicationInput>(
    revision: keyof typeof revisionInputs | "context" | "material",
    changes?: ApplicationChanges<Input>,
  ) =>
  async (
    ctx: PreviewContext,
    preview: AssistantPreview,
    _dependencies: AssistantDependency[],
    input: Input,
  ) => {
    const app = await loadApplication(ctx, input.applicationId);
    const { applicationId } = app;
    if (revision === "material") {
      // The material a person approves sending is the application and criteria versions shown;
      // the run refuses when either has moved on. A refresh rebases them like any other revision.
      bindRevision(
        ctx,
        preview,
        "expectedApplicationVersion",
        input.expectedApplicationVersion,
        app.applicationVersion,
      );
      bindRevision(
        ctx,
        preview,
        "expectedCriteriaVersion",
        input.expectedCriteriaVersion,
        app.criteriaVersion,
      );
    } else if (
      (input.expectedApplicationVersion !== undefined &&
        input.expectedApplicationVersion !== app.applicationVersion) ||
      (input.expectedCriteriaVersion !== undefined &&
        input.expectedCriteriaVersion !== app.criteriaVersion)
    ) {
      throw new PreviewProblem("conflict");
    }
    const version =
      revision === "context"
        ? app.intakeRevision
        : revision === "material"
          ? `application version ${app.applicationVersion}, criteria version ${app.criteriaVersion}`
          : app[revision];
    if (revision !== "context" && revision !== "material") {
      const key = revisionInputs[revision];
      bindRevision(ctx, preview, key, input[key], app[revision]);
    }
    preview.targets.push(target("application", applicationId, app.title, version));
    await changes?.(ctx, preview, input, app.title);
  };

export const workingRevision: ApplicationChanges<ApplicationInput> = async (
  { ops, workspaceSlug, actor },
  preview,
  { applicationId },
  title,
) => {
  const { draft, fingerprint } = recordValue(
    await ops.applicationRecords.readWorkingRevision(actor, { workspaceSlug, applicationId }),
  );
  if (!draft) {
    throw new PreviewProblem("conflict");
  }
  preview.changes = { workingRevision: draft };
  preview.targets.push(target("working_revision", applicationId, title, fingerprint));
};

export const round =
  (bindPreparation: boolean) =>
  async (
    ctx: PreviewContext,
    preview: AssistantPreview,
    _dependencies: AssistantDependency[],
    {
      roundId,
      expectedPreparationRevision,
    }: { roundId: string; expectedPreparationRevision?: number },
  ) => {
    const { ops, actor, workspaceSlug } = ctx;
    const current = await ops.grantmaking.readRound(actor, { workspaceSlug, roundId });
    if (current.status !== "ok") {
      throw new PreviewProblem(current.status);
    }
    const { title, preparationRevision } = current.round;
    preview.targets.push(target("round", current.round.roundId, title, preparationRevision));
    if (bindPreparation) {
      bindRevision(
        ctx,
        preview,
        "expectedPreparationRevision",
        expectedPreparationRevision,
        preparationRevision,
      );
    }
  };

export const roundClosure = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  { roundId: publicId, expectedToken }: ToolInput<"end_funding_round">,
) => {
  const result = await ctx.ops.roundClosure.readRoundClosure(ctx.actor, {
    workspaceSlug: ctx.workspaceSlug,
    publicId,
  });
  if (result.status !== "ok") {
    throw new PreviewProblem(result.status);
  }
  const { token, funded, declined, committed, outstandingReviews, unresolved, endedAt } =
    result.summary;
  if (endedAt) {
    throw new PreviewProblem("ended");
  }
  if (unresolved.length) {
    throw new PreviewProblem("unresolved");
  }
  bindRevision(ctx, preview, "expectedToken", expectedToken, token);
  preview.changes = { funded, declined, committed, outstandingReviews };
  preview.effects.push("Permanently freeze the round and close all outstanding review requests.");
};

export const proposed =
  (kind: "application" | "round") =>
  (
    _ctx: PreviewContext,
    preview: AssistantPreview,
    _dependencies: AssistantDependency[],
    { requestId, title }: { requestId: string; title: string },
  ) => {
    preview.targets.push({ kind, requestId, label: title, version: "proposed" });
  };

export const newContact = (
  _ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  input: ToolInput<"create_contact">,
) => {
  preview.targets.push(target("contact", input.contactId, input.details.name, "new"));
};

const existingContact = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  id?: string | null,
) => {
  if (!id) {
    return;
  }
  const current = await readContact(ctx, id);
  preview.targets.push(target("contact", id, current.name, current.contactRevision));
};

export const linkedContact = (
  ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  { contactId }: { contactId?: string | null },
) => existingContact(ctx, preview, contactId);

export const editedContact = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  { change }: ToolInput<"edit_application">,
) => {
  if (change.action === "save_content") {
    await existingContact(ctx, preview, change.contactId);
  }
};

export const contactStatus = async (
  ctx: PreviewContext,
  preview: AssistantPreview,
  _dependencies: AssistantDependency[],
  { contactId, expectedContactRevision }: ToolInput<"archive_contact" | "restore_contact">,
) => {
  const current = await readContact(ctx, contactId);
  bindRevision(
    ctx,
    preview,
    "expectedContactRevision",
    expectedContactRevision,
    current.contactRevision,
  );
  preview.targets.push(target("contact", contactId, current.name, current.contactRevision));
};
