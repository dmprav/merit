import { fn } from "storybook/test";

import type * as actual from "../round-closure.functions";

export const readRoundClosure = fn<typeof actual.readRoundClosure>();
export const endRound = fn<typeof actual.endRound>();
export const confirmDecisionConditions = fn<typeof actual.confirmDecisionConditions>();
