import { walkKeysetPages } from "@merit/db/paging";

import type { AssistantWork } from "../../api/workflow";

type PendingConversation = { userId: string; workspaceSlug: string; id: string };

type Dependencies = {
  configured: boolean;
  /** Worker-only scan across workspaces by conversation ID, including outstanding receipts. */
  needingWork: (limit: number, after: string) => Promise<PendingConversation[]>;
  wake: (work: AssistantWork) => Promise<boolean>;
};

/** Wake committed work after a missed handoff. The workflow loads it under the owner's access. */
export const reconcileAssistantConversations = async ({
  configured,
  needingWork,
  wake,
}: Dependencies) => {
  if (!configured) {
    return { listed: 0, started: 0 };
  }
  return walkKeysetPages<PendingConversation>(
    (limit, after) => needingWork(limit, after?.id ?? ""),
    ({ userId, workspaceSlug, id }) => wake({ userId, workspaceSlug, conversationId: id }),
  );
};
