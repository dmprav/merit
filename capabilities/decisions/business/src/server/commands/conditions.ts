import { lockOpenApplicationCase } from "@merit/applications/locks";
import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { writeWorkspace } from "@merit/organizations/transactions";

import {
  confirmDecisionConditionsInput,
  type ConfirmDecisionConditionsRequest,
} from "../../api/commands";
import { recordConditionConfirmation } from "../persistence/commands/conditions";
import { readDecisionHead } from "../persistence/projections";

export const confirmDecisionConditions = async (
  db: Database,
  actor: Actor,
  input: ConfirmDecisionConditionsRequest,
) => {
  const parsed = confirmDecisionConditionsInput.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid" } as const;
  }
  const request = parsed.data;
  return writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
    const locked = await lockOpenApplicationCase(tx, actor.userId, request);
    if (locked.status === "not_found") {
      return locked;
    }
    if (locked.status === "invalid") {
      return { status: "invalid" } as const;
    }
    const access = locked.identity;
    const head = await readDecisionHead(tx, access.caseId);
    if (head?.revision !== request.expectedRevision) {
      return { status: "conflict" } as const;
    }
    if (access.withdrawn || head.decision.outcome !== "Fund with conditions") {
      return { status: "invalid" } as const;
    }
    await recordConditionConfirmation(tx, actor, access.actor.name, access, head.revision);
    return { status: "ok" } as const;
  });
};
