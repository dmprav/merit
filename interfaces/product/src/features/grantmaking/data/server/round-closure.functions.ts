import { createServerFn } from "@tanstack/react-start";

import { withActor } from "@merit/auth/request";
import {
  confirmDecisionConditionsInput,
  endRoundInput,
  roundClosureInput,
} from "@merit/grantmaking/api";

export const readRoundClosure = createServerFn({ method: "GET" })
  .validator(roundClosureInput)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) =>
      context.grantmaking.readRoundClosure(actor, data),
    ),
  );

export const endRound = createServerFn({ method: "POST" })
  .validator(endRoundInput)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.grantmaking.endRound(actor, data)),
  );

export const confirmDecisionConditions = createServerFn({ method: "POST" })
  .validator(confirmDecisionConditionsInput)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) =>
      context.grantmaking.confirmDecisionConditions(actor, data),
    ),
  );
