import { z } from "zod";

import type { AssistantPreview } from "@merit/assistant/tools";

import {
  applicationContent,
  bindRevision,
  PreviewProblem,
  readContact,
  target,
  type PreviewContext,
} from "./preview-records";
import { fields } from "./receipt";

const revisionInputs = {
  intakeRevision: "expectedIntakeRevision",
  reviewRevision: "expectedReviewRevision",
  recommendationRevision: "expectedRecommendationRevision",
  decisionRevision: "expectedDecisionRevision",
} as const;

type ApplicationChanges = (
  ctx: PreviewContext,
  preview: AssistantPreview,
  applicationId: string,
  title: string,
) => void | Promise<void>;

const loadApplication = async (ctx: PreviewContext, preview: AssistantPreview) => {
  const applicationId = z.string().parse(preview.input.applicationId);
  const loaded = await ctx.ops.grantmaking.readApplication(ctx.actor, {
    workspaceSlug: ctx.workspaceSlug,
    applicationId,
  });
  if (loaded.status !== "ok") {
    throw new PreviewProblem(loaded.status);
  }
  return loaded.application;
};

export const confirmConditions = async (ctx: PreviewContext, preview: AssistantPreview) => {
  const app = await loadApplication(ctx, preview);
  const current = app.decision;
  if (app.withdrawn || app.roundEndedAt || current?.decision.outcome !== "Fund with conditions") {
    throw new PreviewProblem("unavailable");
  }
  bindRevision(ctx, preview.input, "expectedDecisionRevision", current.revision);
  preview.targets.push(target("application", app.applicationId, app.title, current.revision));
  preview.changes = { conditionsMet: current.decision.conditions, amount: current.decision.amount };
};

export const application =
  (revision: keyof typeof revisionInputs | "context" | "material", changes?: ApplicationChanges) =>
  async (ctx: PreviewContext, preview: AssistantPreview) => {
    const app = await loadApplication(ctx, preview);
    const { input } = preview;
    const { applicationId } = app;
    if (revision === "material") {
      // The material a person approves sending is the application and criteria versions shown;
      // the run refuses when either has moved on. A refresh rebases them like any other revision.
      bindRevision(ctx, input, "expectedApplicationVersion", app.applicationVersion);
      bindRevision(ctx, input, "expectedCriteriaVersion", app.criteriaVersion);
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
      bindRevision(ctx, input, revisionInputs[revision], app[revision]);
    }
    preview.targets.push(target("application", applicationId, app.title, version));
    await changes?.(ctx, preview, applicationId, app.title);
  };

export const workingRevision: ApplicationChanges = async (ctx, preview, applicationId, title) => {
  const draft = await applicationContent(ctx, applicationId, "working_revision");
  if (draft.value == null) {
    throw new PreviewProblem("conflict");
  }
  preview.changes = { workingRevision: draft.value };
  preview.targets.push(target("working_revision", applicationId, title, draft.version));
};

export const round =
  (bindPreparation: boolean) => async (ctx: PreviewContext, preview: AssistantPreview) => {
    const { ops, actor, workspaceSlug } = ctx;
    const roundId = z.string().parse(preview.input.roundId);
    const current = await ops.grantmaking.readRound(actor, { workspaceSlug, roundId });
    if (current.status !== "ok") {
      throw new PreviewProblem(current.status);
    }
    const { title, preparationRevision } = current.round;
    preview.targets.push(target("round", current.round.roundId, title, preparationRevision));
    if (bindPreparation) {
      bindRevision(ctx, preview.input, "expectedPreparationRevision", preparationRevision);
    }
  };

export const roundClosure = async (ctx: PreviewContext, preview: AssistantPreview) => {
  const publicId = z.string().parse(preview.input.roundId);
  const result = await ctx.ops.grantmaking.readRoundClosure(ctx.actor, {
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
  bindRevision(ctx, preview.input, "expectedToken", token);
  preview.changes = { funded, declined, committed, outstandingReviews };
  preview.effects.push("Permanently freeze the round and close all outstanding review requests.");
};

export const proposed =
  (kind: "application" | "round") => (_ctx: PreviewContext, preview: AssistantPreview) => {
    preview.targets.push({
      kind,
      requestId: z.string().parse(preview.input.requestId),
      label: z.string().parse(preview.input.title),
      version: "proposed",
    });
  };

export const newContact = (_ctx: PreviewContext, preview: AssistantPreview) => {
  const { input } = preview;
  preview.targets.push(
    target(
      "contact",
      z.string().parse(input.contactId),
      z.string().parse(fields(input.details).name),
      "new",
    ),
  );
};

export const contact =
  (source: "contactId" | "change.contactId", bindContact = false) =>
  async (ctx: PreviewContext, preview: AssistantPreview) => {
    const { input } = preview;
    const id = source === "contactId" ? input.contactId : fields(input.change).contactId;
    if (typeof id === "string") {
      const current = await readContact(ctx, id);
      if (bindContact) {
        bindRevision(ctx, input, "expectedContactRevision", current.contactRevision);
      }
      preview.targets.push(target("contact", id, current.name, current.contactRevision));
    }
  };
