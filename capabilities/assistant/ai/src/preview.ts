import type { AssistantDependency, AssistantPreview } from "@merit/assistant/tools";
import type { WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

import type { AssistantContext } from "./operations";
import { assistantPolicy } from "./policy";
import { PreviewProblem } from "./preview-records";
import { receipt } from "./receipt";

export const prepareWrite = async (
  context: AssistantContext,
  name: WorkspaceToolName,
  input: Record<string, unknown>,
  refresh = false,
  stored = refresh,
) => {
  const ctx = { ...context, refresh, stored };
  const preview: AssistantPreview = { name, input: { ...input }, targets: [], effects: [] };
  const policy = assistantPolicy[name];
  const dependencies: AssistantDependency[] = [{ kind: policy.access }];
  if (!policy.preview) {
    return { ...receipt("invalid_input"), dependencies };
  }
  try {
    for (const build of policy.preview) {
      await build(ctx, preview, dependencies);
    }
    if (!preview.targets.length) {
      throw new PreviewProblem("unavailable");
    }
    if (preview.effects.length === 0) {
      const labels = preview.targets.map((target) => target.label);
      const outcome =
        name === "record_committee_decision" && typeof preview.input.outcome === "string"
          ? ` (${preview.input.outcome})`
          : "";
      preview.effects.push(`${name.replaceAll("_", " ")}${outcome}: ${labels.join(", ")}`);
    }
    return { ...receipt("ok"), dependencies, preview };
  } catch (error) {
    if (!(error instanceof PreviewProblem)) {
      throw error;
    }
    return { ...receipt(error.status), dependencies };
  }
};
