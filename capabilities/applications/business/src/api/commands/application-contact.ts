import { z } from "zod";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";

const workspace = z.strictObject({ workspaceSlug: workspaceSlugSchema });
export const selectContactInputSchema = workspace.extend({
  publicId: publicIdSchema,
  expectedRevision: z.number().int().nonnegative().optional(),
  contactId: z.uuid().nullable(),
});

export const selectContactRequestSchema = selectContactInputSchema
  .extend({ requireCurrentRevision: z.boolean().optional() })
  .refine(
    ({ requireCurrentRevision, expectedRevision }) =>
      !requireCurrentRevision || expectedRevision !== undefined,
    { path: ["expectedRevision"], message: "expectedRevision is required for this change." },
  );

export type SelectContactRequest = z.infer<typeof selectContactRequestSchema>;
