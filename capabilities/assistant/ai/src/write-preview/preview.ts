import type { AssistantDependency, AssistantPreview } from "@merit/assistant/tools";
import type { WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

import type { AssistantContext } from "../operations";
import { receipt } from "../receipt";
import type { Access, WritePreview } from "../registration";
import { PreviewProblem } from "./preview-records";

export const prepareWrite = async <Input>({
  context,
  name,
  access,
  steps,
  input,
  parsed,
  refresh,
}: {
  context: AssistantContext;
  name: WorkspaceToolName;
  access: Access;
  steps: WritePreview<Input>;
  input: Record<string, unknown>;
  parsed: Input;
  refresh: boolean;
}) => {
  const ctx = { ...context, refresh };
  const preview: AssistantPreview = { name, input: { ...input }, targets: [], effects: [] };
  const dependencies: AssistantDependency[] = [{ kind: access }];
  try {
    for (const build of steps) {
      await build(ctx, preview, dependencies, parsed);
    }
    if (!preview.targets.length) {
      throw new PreviewProblem("unavailable");
    }
    if (preview.effects.length === 0) {
      const labels = preview.targets.map((target) => target.label);
      preview.effects.push(`${name.replaceAll("_", " ")}: ${labels.join(", ")}`);
    }
    return { ...receipt("ok"), dependencies, preview };
  } catch (error) {
    if (!(error instanceof PreviewProblem)) {
      throw error;
    }
    return { ...receipt(error.status), dependencies };
  }
};
