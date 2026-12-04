import { z } from "zod";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";

const workspace = z.strictObject({ workspaceSlug: workspaceSlugSchema });
export const selectContactRequestSchema = workspace.extend({
  publicId: publicIdSchema,
  expectedRevision: z.number().int().nonnegative().optional(),
  contactId: z.uuid().nullable(),
});

export type SelectContactRequest = z.infer<typeof selectContactRequestSchema>;
