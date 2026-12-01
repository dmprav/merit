import { z } from "zod";

import { publicIdSchema } from "@merit/db/identifiers";
import { workspaceSlugSchema } from "@merit/organizations/api";

export const roundClosureInput = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  publicId: publicIdSchema,
});
export const endRoundInput = roundClosureInput.extend({ expectedToken: z.hash("sha256") });

export type EndRoundRequest = z.infer<typeof endRoundInput>;
