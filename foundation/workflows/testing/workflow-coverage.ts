import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { bundleWorkflowCode } from "@temporalio/worker";

import type { Keyring } from "../src/encryption/keyring.ts";
import { createDataConverter } from "../src/encryption/payload-codec.ts";
import type { WorkflowSource } from "../src/worker/worker.ts";

const bundles = new Map<string, Promise<WorkflowSource>>();

const materializeBundle = async (
  workflowsPath: string,
  directory: string,
  keyring: Keyring,
): Promise<WorkflowSource> => {
  const { failureConverterPath, payloadConverterPath } = createDataConverter(keyring);
  const { code } = await bundleWorkflowCode({
    workflowsPath,
    failureConverterPath,
    payloadConverterPath,
  });
  const mapStart = code.lastIndexOf("//# sourceMappingURL=data:");
  if (mapStart < 0) {
    throw new Error(`The Temporal bundle for ${workflowsPath} has no inline source map.`);
  }
  // Vitest reads the first marker. Neutralize bundled dependency markers and
  // normalize the SDK's final map header without shifting any executable offset.
  const body = code
    .slice(0, mapStart)
    .replace(/^[\t ]*\/\/#\s*(?=sourceMappingURL=)/gmu, (comment) => comment.replace("#", " "));
  const map = code
    .slice(mapStart)
    .replace("application/json;charset=utf-8;base64,", "application/json;base64,");
  const codePath = join(directory, `workflow-${randomUUID()}.js`);
  await writeFile(codePath, body + map);
  return { workflowBundle: { codePath } };
};

export const measureWorkflowSource = (
  source: WorkflowSource,
  keyring: Keyring,
): WorkflowSource | Promise<WorkflowSource> => {
  const directory = process.env.MERIT_WORKFLOW_COVERAGE_DIRECTORY;
  if (!directory || !("workflowsPath" in source)) {
    return source;
  }
  // Several tests start new workers on unique queues from the same workflow entry point.
  const bundle =
    bundles.get(source.workflowsPath) ??
    materializeBundle(source.workflowsPath, directory, keyring);
  bundles.set(source.workflowsPath, bundle);
  return bundle;
};
