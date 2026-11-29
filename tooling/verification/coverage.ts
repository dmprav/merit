import type { TestUserConfig } from "vite-plus";

export const coverageDefaults = {
  provider: "v8",
  reporter: ["text", "html", "json-summary"],
  reportOnFailure: true,
  thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
} satisfies TestUserConfig["coverage"];

// The V8 provider reads range hints from original source lines, including strings.
export const coverageRangeHint = /(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:start|stop)\b/u;
export const coverageNodeHint =
  /^\s*\*?\s*(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:next|if|else|file)\b/u;
