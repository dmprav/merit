import { activeAssignmentStatuses, type AssistantDependency } from "@merit/assistant/tools";

import type { AssistantContext, AssistantWorkspace } from "./operations";

export const workspacePermits = (
  workspace: AssistantWorkspace,
  kind: AssistantDependency["kind"],
) => {
  switch (kind) {
    case "membership":
      return true;
    case "grants":
      return workspace.canWorkOnGrants;
    case "team":
      return workspace.canViewTeam;
    case "assignment":
    case "reviewer":
      return workspace.canAssessGrants;
  }
};

export const activeAssignment = (status: unknown) =>
  activeAssignmentStatuses.some((active) => active === status);

export const permitsAll = async (
  { ops, workspaceSlug, actor }: AssistantContext,
  dependencies: AssistantDependency[],
) => {
  const workspace = await ops.readWorkspace(actor, workspaceSlug);
  if (!workspace || workspace.slug !== workspaceSlug) {
    return false;
  }
  if (!dependencies.every((dependency) => workspacePermits(workspace, dependency.kind))) {
    return false;
  }
  const assignments = dependencies.filter((dependency) => dependency.kind === "assignment");
  if (!assignments.length) {
    return true;
  }
  const ids = [...new Set(assignments.map((dependency) => dependency.assignmentId))];
  const rows = await ops.reviewer.assignmentAuthority(actor, workspaceSlug, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return assignments.every(({ assignmentId, active, evidence }) => {
    const row = byId.get(assignmentId);
    return (
      !!row && (!active || activeAssignment(row.status)) && (!evidence || row.evidenceAvailable)
    );
  });
};
