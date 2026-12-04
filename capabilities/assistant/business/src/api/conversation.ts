import { z } from "zod";

import { assistantStatuses } from "../domain/checkpoint";
import { actionStatuses, savedEvidenceSchema } from "../domain/state";
import { assistantCitationSchema, assistantPreviewSchema } from "../domain/tools";

const status = z.enum(assistantStatuses);
const citation = assistantCitationSchema.extend({ key: z.string() });
export { savedEvidenceSchema };

export const conversationSnapshot = z.object({
  id: z.string(),
  status,
  revision: z.number(),
  pendingDelivery: z.literal(true).optional(),
  messages: z.array(
    z.discriminatedUnion("role", [
      z.object({ role: z.literal("user"), text: z.string(), page: z.string().optional() }),
      z.object({ role: z.literal("assistant"), text: z.string(), citations: z.array(citation) }),
    ]),
  ),
  groups: z.array(
    z.object({
      id: z.string(),
      actions: z.array(
        z.object({
          id: z.string(),
          preview: assistantPreviewSchema,
          status: z.enum(actionStatuses),
          result: z.record(z.string(), z.unknown()).optional(),
          canRetry: z.boolean(),
        }),
      ),
    }),
  ),
  progress: z.array(
    z.object({ name: z.string(), status: z.unknown(), citations: z.array(citation) }),
  ),
  error: z.string().optional(),
  retryAt: z.iso.datetime().optional(),
});
const conversationSummary = z.object({
  id: z.string(),
  status,
  revision: z.number(),
  updatedAt: z.string(),
  title: z.string().nullable(),
  lastInteractionAt: z.string().nullish(),
});
export const conversationList = z.object({
  entries: z.array(conversationSummary),
  next: z.object({ id: z.string(), updatedAt: z.string() }).nullable(),
});

/** Committed delivery receipts can change even after the turn has stopped or completed. */
export const shouldWatchConversation = (snapshot: { status: string; pendingDelivery?: boolean }) =>
  snapshot.status === "running" || snapshot.pendingDelivery === true;

export type Conversation = z.infer<typeof conversationSnapshot>;

export type Summary = z.infer<typeof conversationSummary>;

export type ConversationPage = z.infer<typeof conversationList>;

export type Evidence = z.infer<typeof savedEvidenceSchema>;
