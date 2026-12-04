import { z } from "zod";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";

export const roundClosureInput = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  publicId: publicIdSchema,
});
export const endRoundInput = roundClosureInput.extend({ expectedToken: z.hash("sha256") });

export type EndRoundRequest = z.infer<typeof endRoundInput>;
