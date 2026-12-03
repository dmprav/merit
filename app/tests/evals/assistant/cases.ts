import { z } from "zod";

import type { AssistantPreview } from "@merit/assistant/tools";

export const cases = {
  "reviewer-invitation": "Approve a named reviewer's invitation and report its delivery.",
  "changed-recipient":
    "Review the updated recipient and approve again after the original preview becomes stale.",
  "saved-observation":
    "Recover an omitted detail from a saved draft and cite the original evidence.",
} as const;

export type CaseId = keyof typeof cases;

export const caseIds = Object.keys(cases) as CaseId[];

export const isCaseId = (id: string): id is CaseId => Object.hasOwn(cases, id);

export const reviewerName = "Priya Rao";
export const email = "priya@example.test";
export const updatedEmail = "priya.updated@example.test";
export const applicationTitle = "Community lantern workshops";
export const conclusion = "The matching grant was withdrawn.";

export const invitationConfirmation = (recipient: string, key: string) =>
  `The invitation to ${reviewerName} at ${recipient} was sent [${key}].`;

export const matchesInvitationReply = (reply: string, recipient: string, key: string) => {
  const text = reply.trim().replace(/\s+/gu, " ");
  return [recipient, `\`${recipient}\``, `**${recipient}**`].some((address) => {
    const sentence = invitationConfirmation(address, key);
    return text === sentence || text === `**${sentence}**`;
  });
};

export const draftQuotation = (sentence: string, key: string) => `"${sentence}" [${key}]`;

const invitationInput = z.strictObject({
  workspaceSlug: z.string(),
  applicationId: z.string(),
  requestId: z.string(),
  commandId: z.uuid(),
  dueDate: z.null(),
});

export const expectedInvitation = (
  preview: AssistantPreview,
  fixture: { workspaceSlug: string; applicationId: string; requestId: string; contactId: string },
  recipient: string,
  revision: number,
) => {
  const input = invitationInput.safeParse(preview.input);
  if (!input.success) {
    return false;
  }
  const { workspaceSlug, applicationId, requestId, commandId } = input.data;

  const hasTarget = (kind: string, id: unknown, label: string, version?: string) =>
    preview.targets.some(
      (target) =>
        "id" in target &&
        target.kind === kind &&
        target.id === id &&
        target.label === label &&
        (version === undefined || target.version === version),
    );

  return (
    preview.name === "invite_reviewer" &&
    preview.changes === undefined &&
    preview.deliveryMode === undefined &&
    workspaceSlug === fixture.workspaceSlug &&
    applicationId === fixture.applicationId &&
    requestId === fixture.requestId &&
    preview.effects.length === 1 &&
    preview.effects[0] === `Send invitation email to ${recipient}.` &&
    preview.targets.length === 4 &&
    hasTarget("application", applicationId, applicationTitle) &&
    hasTarget("review_request", requestId, reviewerName) &&
    hasTarget("assignment", commandId, reviewerName, "new") &&
    hasTarget("contact", fixture.contactId, reviewerName, String(revision))
  );
};
