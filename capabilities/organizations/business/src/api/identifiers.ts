import { z } from "zod";

import { reservedWorkspaceSlugs } from "../domain/workspace-slug";

export const workspaceSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .refine((value) => !reservedWorkspaceSlugs.some((reserved) => reserved === value), {
    params: { reason: "reserved_workspace_slug" },
  });

export const organizationIdInput = z.object({ organizationId: z.string().min(1).max(100) });

export const invitationTokenInput = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });

export const teamInput = z.object({ workspaceSlug: workspaceSlugSchema });
