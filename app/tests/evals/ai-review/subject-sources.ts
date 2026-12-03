import { globSync } from "node:fs";

export const reviewSubjectSources = (repository: string) => [
  ...globSync("app/src/server/ai-providers/**/*.server.ts", { cwd: repository }).sort(),
  "app/src/server/runtime-config.server.ts",
  "app/src/server/http/bounded-body.server.ts",
  "capabilities/organizations/business/src/domain/provider-attempt.ts",
  "capabilities/organizations/business/src/domain/provider-spend.ts",
  "capabilities/reviews/business/src/domain/ai-review/ai-review-prompt.ts",
];
