import type { z } from "zod";

import { withActor } from "@merit/auth/request";
import type { contactApplicationListInput, GrantmakingQueries } from "@merit/grantmaking/api";
import type { Identity } from "@merit/identity";

export const loadContactApplications = (
  input: z.input<typeof contactApplicationListInput>,
  services: Pick<GrantmakingQueries, "listContactApplications"> & {
    currentIdentity: () => Promise<Identity>;
  },
) => withActor(services.currentIdentity, (actor) => services.listContactApplications(actor, input));
