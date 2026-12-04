import { z } from "zod";

import { publicIdSchema } from "@merit/db/identifiers";

export const assistantMessageSchema = z.string().trim().min(1).max(16_000);

const id = publicIdSchema;
const token = z.string().min(1).max(200);
export const assistantCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("settings") }),
  z.strictObject({ action: z.literal("set_consent"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("create") }),
  z.strictObject({ action: z.literal("resume") }),
  z.strictObject({
    action: z.literal("list"),
    limit: z.number().int().min(1).max(100).optional(),
    after: z
      .strictObject({
        updatedAt: z.iso.datetime({ precision: 6 }).refine((value) => !value.startsWith("0000-")),
        id,
      })
      .optional(),
  }),
  z.strictObject({ action: z.literal("open"), id }),
  z.strictObject({
    action: z.literal("evidence"),
    id,
    key: z.string().regex(/^E[1-9][0-9]{0,9}$/),
  }),
  z.strictObject({ action: z.literal("watch"), id }),
  z.strictObject({ action: z.literal("delete"), id }),
  z.strictObject({ action: z.literal("stop"), id }),
  z.strictObject({
    action: z.literal("start"),
    id,
    message: assistantMessageSchema,
    page: z.string().max(1024).optional(),
  }),
  z.strictObject({
    action: z.literal("approve"),
    id,
    previewId: token,
    actionIds: z.array(token).min(1).max(32),
  }),
  z.strictObject({ action: z.literal("decline"), id, previewId: token }),
  z.strictObject({ action: z.literal("retry"), id, previewId: token, actionId: token }),
]);

export type AssistantCommand = z.infer<typeof assistantCommandSchema>;

export const assistantStreamEvent = {
  conversation: "conversation",
  reconnect: "reconnect",
  paused: "paused",
  unavailable: "unavailable",
} as const;

export type AssistantStreamEvent = (typeof assistantStreamEvent)[keyof typeof assistantStreamEvent];
