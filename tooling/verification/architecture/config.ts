import { fileURLToPath } from "node:url";

import { defineConfig } from "vite-plus";

import { policies } from "./dependency-policies.ts";
import { imports } from "./imports";
import { businessRoles } from "./policy-selectors.ts";

const testFiles = [
  "**/*.{test,stories,fixtures,story-fixtures}.{ts,tsx}",
  "**/testing.ts",
  "**/{tests,testing,__mocks__}/**",
  "interfaces/emails/src/features/*/previews/**",
];

// Package exports own public APIs; these policies protect dependency direction and runtime roles.
export default defineConfig({
  lint: {
    categories: { correctness: "off" },
    jsPlugins: [
      {
        name: "boundaries",
        specifier: fileURLToPath(import.meta.resolve("eslint-plugin-boundaries")),
      },
    ],
    ignorePatterns: ["**/routeTree.gen.ts", "**/dist/**", "**/coverage/**"],
    settings: {
      "boundaries/root-path": process.cwd(),
      "boundaries/include": ["**/*.{ts,tsx,js,mjs}"],
      "boundaries/elements": [
        { type: "business", pattern: "capabilities/*/business", partialMatch: false },
        { type: "business", pattern: "capabilities/access", partialMatch: false },
        { type: "ai", pattern: "capabilities/*/ai", partialMatch: false },
        { type: "web", pattern: "capabilities/*/web", partialMatch: false },
        { type: "foundation", pattern: "foundation/*", partialMatch: false },
        { type: "interface", pattern: "interfaces/*", partialMatch: false },
        { type: "app", pattern: "app", partialMatch: false },
        { type: "tooling", pattern: "tooling", partialMatch: false },
      ],
      "boundaries/flag-as-external": {
        // Broken aliases must fail instead of becoming unchecked external dependencies.
        unresolvableAlias: false,
      },
      "boundaries/files": [
        ...Object.entries({
          tooling: [
            "**/*.config.{ts,mjs}",
            "**/{scripts,database}/**",
            "app/routes.ts",
            "interfaces/*/routing.ts",
            "**/*.d.ts",
          ],
          test: testFiles,
          "composition-test": ["**/{tests,testing}/**"],
          pure: [
            "app/src/{request-context,analytics-config}.ts",
            "foundation/analytics/src/posthog-host.ts",
            "capabilities/**/src/{domain,contracts}/**",
            "capabilities/*/business/src/{api,examples}/**",
            "**/src/**/contracts{.ts,/**}",
            "foundation/http/src/**",
            "foundation/{money,dates}/src/**",
            "foundation/auth/src/{cookies,index,local-personas}.ts",
            "foundation/crypto/src/**",
            "foundation/db/src/identifiers.ts",
            "foundation/telemetry/src/{errors,route-label}.ts",
            // Shared translation setup is safe for emails; the browser entry adds UI integration.
            "foundation/i18n/src/{core.ts,en.ts,server.tsx}",
          ],
          server: [
            "app/src/server/**",
            "foundation/analytics/src/{server,server-events}.ts",
            "capabilities/*/ai/src/**",
            "foundation/ai/src/**",
            "capabilities/*/business/src/**",
            "capabilities/access/src/**",
            "foundation/db/src/**",
            "foundation/auth/src/**",
            "foundation/telemetry/src/**",
            "foundation/workflows/src/**",
            "app/src/worker/**",
            "**/*.server.ts",
          ],
          // Workflow modules run in Temporal's deterministic sandbox, not in Node.js.
          workflow: ["**/*.workflow.ts"],
          browser: [
            "app/src/shell/**",
            "app/src/router.tsx",
            "app/src/development/**/*.tsx",
            "capabilities/*/web/src/**",
            "interfaces/{product,admin,site}/src/**",
            "foundation/analytics/src/{index.tsx,posthog.ts}",
            "foundation/{ui,forms,drafts,tables,query,i18n}/src/**",
          ],
          "web-view": ["capabilities/*/web/src/views/**", "interfaces/*/src/**/views/**"],
          "web-controller": [
            "capabilities/*/web/src/controllers/**",
            "interfaces/*/src/**/controllers/**",
          ],
          "web-data": ["capabilities/*/web/src/data/**", "interfaces/*/src/**/data/**"],
          transport: [
            "interfaces/*/src/**/data/server/**",
            "interfaces/*/src/**/*.{functions,server}.ts",
          ],
        }).map(([category, pattern]) => ({ category, pattern })),
        ...Object.entries(businessRoles).map(([role, [path]]) => ({
          category: `business-${role}`,
          pattern: `capabilities/*/business/src/${path}`,
        })),
        {
          category: "business-support",
          pattern:
            "capabilities/organizations/business/src/server/{dependencies,execution,result,invitation-token}.ts",
        },
      ],
      "import/resolver": {
        [fileURLToPath(import.meta.resolve("./resolver.mjs"))]: {},
      },
    },
    overrides: [
      ...imports.overrides,
      {
        files: [
          "**/interfaces/*/src/**/{views,controllers}/**",
          "**/capabilities/*/web/src/{views,controllers}/**",
        ],
        rules: {
          "no-restricted-globals": [
            "error",
            {
              globals: ["fetch", "localStorage", "sessionStorage"],
              checkGlobalObject: true,
            },
          ],
        },
      },
      {
        files: testFiles,
        rules: { "no-restricted-globals": "off" },
      },
    ],
    rules: {
      ...imports.rules,
      "boundaries/no-unknown-files": "error",
      "boundaries/no-unknown-dependencies": "error",
      "boundaries/dependencies": [
        "error",
        {
          default: "allow",
          // File-role rules also apply within a package.
          checkInternals: true,
          checkAllOrigins: true,
          policies,
        },
      ],
    },
  },
});
