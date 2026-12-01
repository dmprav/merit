// Vitest resolves these from app/. Playwright resolves its patterns from app/tests/browser/.
export const integrationTestFiles = [
  "tests/**/*.integration.ts",
  "../capabilities/*/business/tests/**/*.integration.ts",
  "../capabilities/access/tests/**/*.integration.ts",
  "../foundation/*/tests/**/*.integration.ts",
  "../tooling/testing/database/**/*.integration.ts",
];

export const browserSpecFiles = "**/*.spec.ts";
export const demoSpecFiles = "**/*.demo.spec.ts";
