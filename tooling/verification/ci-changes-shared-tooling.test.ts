import { describe, expect, test } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";
import { classifyChangedFiles, loadWorkspacePackages } from "./ci-changes.ts";

const workspacePackages = loadWorkspacePackages(REPO_ROOT);

// Workspace packages import these root tooling modules by relative path, so no package owns them.
describe("ci-changes for root tooling modules that packages import", () => {
  test("runs the Storybook browser suites when the visual baseline targets change", () => {
    // tooling/storybook/tests/browser/visual.spec.ts registers one screenshot test per target.
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["tooling/visual-targets.ts"],
      workspacePackages,
    });
    expect(result.run_storybook).toBe(true);
  });

  test("runs the app and Storybook browser suites when the shared test environment loader changes", () => {
    // @merit/test-support/env re-exports tooling/env.ts for app and Storybook server configs.
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["tooling/env.ts"],
      workspacePackages,
    });
    expect({ app: result.run_app, storybook: result.run_storybook }).toEqual({
      app: true,
      storybook: true,
    });
  });
});
