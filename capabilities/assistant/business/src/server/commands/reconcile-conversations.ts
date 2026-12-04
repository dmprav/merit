import type { AssistantWork } from "../../api/workflow";

type Dependencies = {
  configured: boolean;
  /** Worker-only scan across workspaces by conversation ID, including outstanding receipts. */
  needingWork: (
    limit: number,
    after: string,
  ) => Promise<Array<{ userId: string; workspaceSlug: string; id: string }>>;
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
  const pageSize = 100;
  let after = "";
  let listed = 0;
  let started = 0;
  for (;;) {
    const page = await needingWork(pageSize, after);
    for (const { userId, workspaceSlug, id } of page) {
      listed += 1;
      if (await wake({ userId, workspaceSlug, conversationId: id })) {
        started += 1;
      }
    }
    const last = page.at(-1);
    if (!last || page.length < pageSize) {
      return { listed, started };
    }
    after = last.id;
  }
};
