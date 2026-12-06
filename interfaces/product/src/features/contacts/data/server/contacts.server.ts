import type { z } from "zod";

import { withActor } from "@merit/auth/request";
import type { ContactService, contactProfileInput } from "@merit/contacts/api";
import type { contactApplicationListInput, GrantmakingQueries } from "@merit/grantmaking/api";
import type { Identity } from "@merit/identity";

export const loadContactApplications = (
  input: z.input<typeof contactApplicationListInput>,
  services: Pick<GrantmakingQueries, "listContactApplications"> & {
    currentIdentity: () => Promise<Identity>;
  },
) => withActor(services.currentIdentity, (actor) => services.listContactApplications(actor, input));

/** Reads one contact's page as the signed-in person; the contacts service owns authorization. */
export const readContactProfile = ({
  data,
  context,
}: {
  data: z.output<typeof contactProfileInput>;
  context: {
    currentIdentity: () => Promise<Identity>;
    contacts: Pick<ContactService, "getContactProfile">;
  };
}) =>
  withActor(context.currentIdentity, (actor) => context.contacts.getContactProfile(actor, data));
