import { createServerFn } from "@tanstack/react-start";

import { withActor } from "@merit/auth/request";
import {
  createOrganizationInput,
  organizationIdInput,
  renameOrganizationInput,
  replaceInvitationInput,
} from "@merit/organizations/api";

import { loadOrganization, loadOrganizations } from "./organizations.server";

export const listOrganizations = createServerFn({ method: "GET" }).handler(({ context }) =>
  loadOrganizations(context),
);
export const readOrganization = createServerFn({ method: "GET" })
  .validator(organizationIdInput)
  .handler(({ context, data }) => loadOrganization(context, data));
export const createOrganization = createServerFn({ method: "POST" })
  .validator(createOrganizationInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) =>
      context.operatorOrganizations.create(actor, data),
    ),
  );
export const renameOrganization = createServerFn({ method: "POST" })
  .validator(renameOrganizationInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) =>
      context.operatorOrganizations.rename(actor, data),
    ),
  );
export const inviteAdministrator = createServerFn({ method: "POST" })
  .validator(replaceInvitationInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) =>
      context.operatorOrganizations.invite(actor, data),
    ),
  );
export const revokeInvitation = createServerFn({ method: "POST" })
  .validator(organizationIdInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) =>
      context.operatorOrganizations.revoke(actor, data),
    ),
  );
