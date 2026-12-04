import type { DatabaseRunner } from "@merit/db";
import type { Actor } from "@merit/identity";

import { changeAssistantConsent } from "./persistence/commands/ai-consent";
import { writeWorkspace } from "./persistence/tenant";

export {
  AssistantStoreError,
  hasAssistantConsent,
  readAssistantOwner,
  type AssistantOwner,
} from "./persistence/assistant-access";
export { lockAssistantOwner } from "./persistence/commands/ai-consent";

export const setWorkspaceAiConsent = (
  database: DatabaseRunner,
  actor: Actor,
  slug: string,
  enabled: boolean,
) =>
  database((db) =>
    writeWorkspace(db, actor.userId, slug, (tx) =>
      changeAssistantConsent(tx, { ...actor, slug }, enabled),
    ),
  );
