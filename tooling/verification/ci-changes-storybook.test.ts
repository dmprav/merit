import { expect, test } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";
import { classifyChangedFiles, loadWorkspacePackages } from "./ci-changes.ts";

const workspacePackages = loadWorkspacePackages(REPO_ROOT);

// Stories under capabilities/*/web and interfaces/product run these packages' code at runtime:
// workspace-search.stories.tsx calls createQueryClient from @merit/query, and
// decision-editor.stories.tsx calls decodeDecision from @merit/decisions/domain.
test.each(["foundation/query/src/index.ts", "capabilities/decisions/business/src/index.ts"])(
  "runs Storybook when %s changes code that stories render",
  (changedFile) => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: [changedFile],
      workspacePackages,
    });
    expect(result.full_run).toBe(false);
    expect(result.run_storybook).toBe(true);
  },
);
