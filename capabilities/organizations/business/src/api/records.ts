import type { OrganizationSubject, TeamAccess } from "@merit/access";

export type InvitationMessage = {
  id: string;
  to: string;
  organizationName: string;
  url: string;
  expiresAt: Date;
  administration: OrganizationSubject["administration"];
  role: TeamAccess["role"];
};

export type Organization = {
  id: string;
  name: string;
  slug: string;
  kind: "standard" | "demo";
  demoExpiresAt: Date | null;
  demoSeedVersion: number | null;
};

export type AccessRequest = {
  email: string;
  requestedAt: Date;
  reviewedAt: Date | null;
  reviewedBy: string | null;
};
