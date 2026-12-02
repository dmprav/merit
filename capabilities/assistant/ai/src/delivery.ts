import type {
  AssistantCatalog,
  AssistantExecution,
  AssistantReceipt,
} from "@merit/assistant/tools";

import type { ToolInput, ToolSuccess } from "./tool-types";

type DeliveryAction = "retry_notification" | "resend";

const deliveryReceipt = async (
  input: ToolInput<"invite_reviewer"> | ToolInput<"manage_reviewer_assignment">,
  { assignment }: ToolSuccess<"invite_reviewer">,
  observation: AssistantReceipt,
  preview: AssistantCatalog["preview"],
  action: DeliveryAction,
): Promise<AssistantExecution> => {
  const delivery = action === "retry_notification" ? assignment.notification : assignment.delivery;
  if (delivery !== "failed") {
    return { ...observation, kind: "completed" };
  }
  // The assignment committed. A retry may send its email only.
  const retry = await preview("manage_reviewer_assignment", {
    workspaceSlug: input.workspaceSlug,
    applicationId: input.applicationId,
    assignmentId: assignment.id,
    expectedRevision: assignment.revision,
    commandId: crypto.randomUUID(),
    note: "",
    action,
  });
  return {
    ...observation,
    kind: "failed",
    result: { ...observation.result, status: "delivery_failed" },
    retry: retry.preview,
  };
};

export const invitationDelivery = (
  input: ToolInput<"invite_reviewer">,
  result: ToolSuccess<"invite_reviewer">,
  observation: AssistantReceipt,
  preview: AssistantCatalog["preview"],
) => deliveryReceipt(input, result, observation, preview, "resend");

export const assignmentDelivery = (
  input: ToolInput<"manage_reviewer_assignment">,
  result: ToolSuccess<"manage_reviewer_assignment">,
  observation: AssistantReceipt,
  preview: AssistantCatalog["preview"],
): AssistantExecution | Promise<AssistantExecution> =>
  input.action === "retry_notification" || input.action === "resend"
    ? deliveryReceipt(input, result, observation, preview, input.action)
    : { ...observation, kind: "completed" };
