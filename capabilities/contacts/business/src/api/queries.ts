import { z } from "zod";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";

import { contactAddress } from "./identifiers";
import type { ContactRecord } from "./records";

export const contactsRequestSchema = z.strictObject({ workspaceSlug: workspaceSlugSchema });

/** A contact as its workspace's managers see it, addressed by its URL-facing public ID. */
export type ContactProfile = Omit<ContactRecord, "organizationId">;

export type DirectoryContact = ContactProfile & {
  applicationTitles: string[];
};

export type ContactDirectory = {
  status: "ok";
  contacts: DirectoryContact[];
  workspaceName: string;
};

export const contactListInput = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  after: z.uuid().optional(),
  limit: z.number().int().min(1).max(50).default(20),
  archived: z.boolean().optional(),
});
export const contactReadInput = z.strictObject(contactAddress);
export const contactProfileInput = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  publicId: publicIdSchema,
});

// MCP addresses contacts by contactId; the public ID stays out of its inputs and outputs.
export type ContactSummary = Omit<
  ContactRecord,
  "id" | "publicId" | "organizationId" | "revision"
> & {
  contactId: string;
  contactRevision: number;
};

export type ContactSummaryPage = {
  status: "ok";
  contacts: ContactSummary[];
  nextCursor: string | null;
};
