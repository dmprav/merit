import { createServerFn } from "@tanstack/react-start";

import { withActor } from "@merit/auth/request";
import { invitationTokenInput } from "@merit/organizations/api";

export const readWorkspaces = createServerFn({ method: "GET" }).handler(({ context }) => {
  return withActor(context.currentIdentity, async (actor) => {
    const result = await context.workspaceDiscovery.workspaces(actor);
    return {
      ...result,
      draftScope: actor.userId,
      canAdminister: await context.operatorOrganizations.canAdminister(actor),
    };
  });
});
export const readInvitation = createServerFn({ method: "GET" })
  .validator(invitationTokenInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) =>
      context.invitationAcceptance.invitation(actor, data),
    ),
  );
export const acceptInvitation = createServerFn({ method: "POST" })
  .validator(invitationTokenInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) => context.invitationAcceptance.accept(actor, data)),
  );
