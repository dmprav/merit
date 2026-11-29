import type { TestUserConfig } from "vite-plus";

export const coverageDefaults = {
  provider: "v8",
  reporter: ["text", "html", "json-summary"],
  reportOnFailure: true,
  thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
} satisfies TestUserConfig["coverage"];

// Node-level hints begin a comment. The V8 provider also honors range hints after other text.
export const hasCoverageIgnoreDirective = (comment: string) =>
  /^\s*\*?\s*(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:next|if|else|file)\b/u.test(comment) ||
  /(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:start|stop)\b/u.test(comment);
