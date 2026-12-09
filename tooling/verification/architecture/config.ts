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

const productSource = [
  "**/app/src/**",
  "**/capabilities/*/web/src/**",
  "**/foundation/*/src/**",
  "**/interfaces/*/src/**",
];

const matchMedia = {
  name: "matchMedia",
  message: "Use the shared media query helpers in foundation/ui/src/foundations/viewport.ts.",
};

const businessRoleFiles = [
  ...Object.entries(businessRoles).map(([role, [path]]) => ({
    category: `business-${role}`,
    pattern: `capabilities/*/business/src/${path}`,
  })),
  {
    category: "business-support",
    pattern:
      "capabilities/organizations/business/src/server/{dependencies,execution,result,invitation-token}.ts",
  },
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
      {
        name: "merit-architecture",
        specifier: fileURLToPath(new URL("./local-rules.ts", import.meta.url)),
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
            // Storage stays server-only even when a file uses the shared contract naming convention.
            "!(foundation)/**/src/**/contracts{.ts,/**}",
            "foundation/!(storage)/**/src/**/contracts{.ts,/**}",
            "foundation/http/src/**",
            "foundation/{money,dates,identity,public-id}/src/**",
            "foundation/crypto/src/index.ts",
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
            "foundation/storage/src/**",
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
          "business-domain": ["capabilities/access/src/domain/**"],
          "access-persistence": ["capabilities/access/src/persistence/**"],
        }).map(([category, pattern]) => ({ category, pattern })),
        ...businessRoleFiles,
      ],
      "import/resolver": {
        [fileURLToPath(import.meta.resolve("./resolver.mjs"))]: {},
      },
    },
    overrides: [
      ...imports.overrides,
      {
        files: ["**/capabilities/*/web/src/views/**", "**/interfaces/*/src/**/views/**"],
        excludeFiles: [...testFiles, "**/interfaces/emails/src/**", "**/*.server.ts"],
        rules: { "merit-architecture/feature-view-date-formatting": "error" },
      },
      {
        files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
        excludeFiles: ["**/foundation/crypto/src/**"],
        rules: { "merit-architecture/subtle-digest": "error" },
      },
      {
        files: productSource,
        excludeFiles: [...testFiles, "**/foundation/ui/src/foundations/is-composing.ts"],
        rules: { "merit-architecture/keyboard-composition": "error" },
      },
      {
        files: productSource,
        excludeFiles: [...testFiles, "**/foundation/ui/src/foundations/viewport.ts"],
        rules: {
          "no-restricted-globals": ["error", { globals: [matchMedia], checkGlobalObject: true }],
        },
      },
      {
        files: ["**/capabilities/*/business/src/server/**"],
        excludeFiles: [...testFiles, ...businessRoleFiles.map(({ pattern }) => `**/${pattern}`)],
        rules: { "merit-architecture/business-server-role": "error" },
      },
      {
        files: [
          "**/interfaces/*/src/**/{views,controllers}/**",
          "**/interfaces/*/src/{routes,features}/**",
          "**/capabilities/*/web/src/{views,controllers}/**",
        ],
        excludeFiles: [
          ...testFiles,
          "**/interfaces/*/src/**/{data,transport}/**",
          "**/interfaces/*/src/**/*.{functions,server}.ts",
        ],
        rules: {
          "no-restricted-globals": [
            "error",
            {
              globals: ["fetch", "localStorage", "sessionStorage", matchMedia],
              checkGlobalObject: true,
            },
          ],
        },
      },
    ],
    rules: {
      ...imports.rules,
      "boundaries/no-unknown-files": "error",
      "boundaries/no-unknown-dependencies": "error",
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          // File-role rules also apply within a package.
          checkInternals: true,
          checkAllOrigins: true,
          policies,
        },
      ],
    },
  },
});
