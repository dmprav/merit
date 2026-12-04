import { executionReceipt, type AssistantCatalog } from "@merit/assistant/tools";
import { assistantWorkspaceCatalog, type WorkspaceToolName } from "@merit/grantmaking-ai/workspace";
import type { Actor } from "@merit/identity";

import { permitsAll, workspacePermits } from "./authority";
import type { AssistantContext, AssistantOperations } from "./operations";
import { assistantPolicy } from "./policy";
import { receipt } from "./receipt";
import { register, type AssistantPolicy } from "./registration";

export type { AssistantOperations } from "./operations";

const scopedDefinitions = ({ actor, ops, workspaceSlug }: AssistantContext) => {
  return assistantWorkspaceCatalog(actor, {
    ...ops,
    organizations: {
      ...ops.organizations,
      workspacesPage: async (_, input) => {
        const workspace = await ops.readWorkspace(actor, workspaceSlug);
        return {
          status: "ok",
          value:
            workspace?.slug === workspaceSlug && (!input.after || workspace.id > input.after)
              ? [workspace]
              : [],
          nextCursor: null,
        };
      },
    },
  });
};

type Registration = ReturnType<typeof register>;

type ListedTool = ReturnType<Registration["definition"]>;

type Policies = { [Name in WorkspaceToolName]: AssistantPolicy<Name> };

const policies: Policies = assistantPolicy;

// Only static provider descriptions and schemas are cached across conversations.
let providerTools: ListedTool[] | undefined;

export const createAssistantCatalog = (
  actor: Actor,
  workspaceSlug: string,
  ops: AssistantOperations,
) => {
  const ctx = { actor, workspaceSlug, ops };
  let bound: Map<string, Registration> | undefined;

  const registrations = () => {
    if (!bound) {
      bound = new Map(
        scopedDefinitions(ctx).map((tool) => [tool.name, register(ctx, tool, policies[tool.name])]),
      );
    }
    return bound;
  };

  const preview: AssistantCatalog["preview"] = async (name, input, source = "model") =>
    registrations().get(name)?.preview(input, source) ?? receipt("invalid_input");

  return {
    list: async () => {
      const workspace = await ops.readWorkspace(actor, workspaceSlug);
      if (workspace?.slug !== workspaceSlug) {
        return [];
      }
      providerTools ??= [...registrations().values()].map((tool) => tool.definition());
      return structuredClone(
        providerTools
          .filter((tool) => workspacePermits(workspace, policies[tool.name].access))
          .map((tool) =>
            workspace.kind === "demo" && tool.name === "invite_reviewer"
              ? {
                  ...tool,
                  description:
                    "Preview and simulate a reviewer invitation in this demo workspace. Approval records a simulated delivery. No email is sent.",
                }
              : tool,
          ),
      );
    },
    permits: (dependencies) => permitsAll(ctx, dependencies),
    preview,
    execute: async (approved) =>
      registrations().get(approved.name)?.execute(approved, preview) ??
      executionReceipt(receipt("invalid_input")),
    readReviewOutcome: async (approved) =>
      registrations().get(approved.name)?.readReviewOutcome(approved),
    cancelReviewOutcome: async (approved) =>
      registrations().get(approved.name)?.cancelReviewOutcome(approved),
    read: async (name, input) => registrations().get(name)?.read(input) ?? receipt("invalid_input"),
  } satisfies AssistantCatalog;
};
