import { matchesGlob } from "node:path";

import type { TestUserConfig } from "vite-plus";

const coverageDefaults = {
  provider: "v8",
  reporter: ["text", "html", "json-summary"],
  reportOnFailure: true,
  thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
} satisfies TestUserConfig["coverage"];

export const coreCoverage = (include: string[], exclude = ["**/*.test.ts"]) => {
  if (process.env.MERIT_COVERAGE !== "1") {
    return { ...coverageDefaults, include, exclude };
  }

  return {
    ...coverageDefaults,
    // Vitest matches loaded external files by absolute path, and seeds unimported
    // files by globbing from the package root.
    include: ["**/*.{ts,tsx}", ...include],
    exclude,
    thresholds: Object.fromEntries(include.map((glob) => [glob, coverageDefaults.thresholds])),
  } satisfies TestUserConfig["coverage"];
};

// Measure deployed source and database entry points alongside workspace source trees.
export const productCoverageIncludes = [
  "app/src/**/*.{ts,tsx}",
  "app/{routes,local-workspace.config}.ts",
  "app/scripts/**/*.ts",
  "capabilities/access/src/**/*.{ts,tsx}",
  "capabilities/*/*/src/**/*.{ts,tsx}",
  "foundation/*/src/**/*.{ts,tsx}",
  "foundation/db/database/**/*.ts",
  "foundation/db/scripts/**/*.ts",
  "interfaces/*/src/**/*.{ts,tsx}",
  "interfaces/*/routing.ts",
];

export const productCoverageExcludes = [
  "**/*.{test,spec,stories,fixtures,story-fixtures,gen,d}.{ts,tsx}",
  "**/{testing,tests,fixtures,__fixtures__,__mocks__}/**",
  "**/node_modules/**",
];

export const isProductCoveragePath = (file: string) =>
  productCoverageIncludes.some((glob) => matchesGlob(file, glob)) &&
  !productCoverageExcludes.some((glob) => matchesGlob(file, glob));

// The V8 provider reads range hints from original source lines, including strings.
export const coverageRangeHint = /(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:start|stop)\b/u;
export const coverageNodeHint =
  /^\s*\*?\s*(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:next|if|else|file)\b/u;
