import type { UserConfig } from "vite-plus";

import {
  importRules,
  allowImports,
  processImports,
  cryptoHashImports,
  telemetryImports,
  temporalImports,
  posthogImports,
  reactAriaImports,
  formImports,
  tableImports,
  clerkImports,
  translationImports,
  translationSetupImports,
  serverLibraries,
  forbidImports,
  frameworks,
  reactAriaLocaleImports,
  restrictedImports,
  webImports,
  dateImports,
  workflowModuleImports,
} from "./restricted-imports.ts";

export const imports = {
  rules: importRules(allowImports(processImports)),
  overrides: [
    {
      files: ["**/foundation/telemetry/**"],
      rules: importRules(allowImports(telemetryImports, processImports)),
    },
    {
      files: ["**/foundation/workflows/**"],
      rules: importRules(allowImports(temporalImports, processImports)),
    },
    {
      files: ["**/foundation/analytics/**"],
      rules: importRules(allowImports(posthogImports, processImports)),
    },
    {
      files: ["**/foundation/ui/**"],
      rules: importRules(allowImports(reactAriaImports, processImports)),
    },
    {
      files: ["**/foundation/forms/**"],
      rules: importRules(allowImports(formImports, processImports)),
    },
    {
      files: ["**/foundation/tables/**"],
      rules: importRules(allowImports(tableImports, processImports)),
    },
    {
      files: ["**/foundation/auth/**"],
      rules: importRules(allowImports(clerkImports, processImports)),
    },
    {
      files: ["**/foundation/i18n/**"],
      rules: importRules(allowImports(translationImports, translationSetupImports, processImports)),
    },
    {
      files: [
        "**/app/src/**",
        "**/interfaces/*/src/**",
        "**/capabilities/*/ai/src/**",
        "**/capabilities/*/business/src/**",
        "**/capabilities/access/src/**",
        "**/foundation/*/src/**",
        "**/capabilities/*/web/src/**",
      ],
      rules: {
        "no-restricted-properties": [
          "error",
          {
            object: "process",
            property: "env",
            message: processImports.message,
          },
        ],
        ...importRules(),
      },
    },
    {
      files: ["**/app/src/server.ts", "**/app/src/worker/main.ts"],
      rules: {
        "no-restricted-properties": "off",
        ...importRules(allowImports(processImports)),
      },
    },
    {
      files: ["**/app/src/**/*.test.*"],
      rules: { "no-restricted-properties": "off" },
    },
    {
      files: ["**/capabilities/*/business/src/server/grant-work.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: restrictedImports,
            paths: [
              {
                name: "@merit/db",
                importNames: ["Transaction"],
                message:
                  "Grant-work contracts must use typed Locked* handles for transaction-scoped work.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["**/foundation/forms/src/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...allowImports(formImports),
              {
                group: [
                  "@tanstack/**",
                  "!@tanstack/react-form",
                  "!@tanstack/react-form/**",
                  "!@tanstack/form-core",
                  "!@tanstack/form-core/**",
                ],
                message: "Routing and application setup belong outside shared forms.",
              },
              {
                regex: `^(@clerk/|@modelcontextprotocol/|${serverLibraries})`,
                message: "Server infrastructure belongs outside shared forms.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["**/foundation/tables/src/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...allowImports(tableImports),
              {
                group: [
                  "@tanstack/**",
                  "!@tanstack/react-table",
                  "!@tanstack/react-table/**",
                  "!@tanstack/table-core",
                  "!@tanstack/table-core/**",
                ],
                message: "Routing and application setup belong outside shared tables.",
              },
              {
                regex: `^(@clerk/|@modelcontextprotocol/|${serverLibraries})`,
                message: "Server infrastructure belongs outside shared tables.",
              },
            ],
          },
        ],
      },
    },
    {
      files: [
        "**/capabilities/*/business/src/domain/**",
        "**/capabilities/*/business/src/api/**",
        "**/capabilities/*/business/src/server/{commands,queries}/**",
        "**/capabilities/access/src/domain/**",
      ],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`),
    },
    {
      files: ["**/foundation/query/src/**"],
      rules: forbidImports(
        `^(@clerk/|@modelcontextprotocol/|@tanstack/(react-router|react-start)|${serverLibraries})`,
      ),
    },
    {
      files: ["**/foundation/auth/src/**"],
      rules: forbidImports(
        "^(@tanstack/|@modelcontextprotocol/|react($|/|-)|i18next($|/)|drizzle-orm(/|$)|pg$)",
        allowImports(clerkImports),
      ),
    },
    {
      files: [
        "**/capabilities/*/business/src/server/persistence/**",
        "**/capabilities/access/src/persistence/**",
        "**/foundation/db/src/**",
        "**/foundation/auth/src/persistence/**",
      ],
      rules: forbidImports(`^(${frameworks})`),
    },
    {
      files: ["**/foundation/telemetry/src/**"],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`, allowImports(telemetryImports)),
    },
    {
      files: ["**/foundation/workflows/src/**"],
      rules: forbidImports(
        "^(@tanstack/|@clerk/|@modelcontextprotocol/|react($|/|-)|i18next($|/)|drizzle-orm(/|$)|pg$)",
        allowImports(temporalImports),
      ),
    },
    {
      files: ["**/foundation/ui/src/**"],
      rules: forbidImports(
        `^(@tanstack/|@clerk/|@modelcontextprotocol/|${serverLibraries})`,
        allowImports(reactAriaImports),
      ),
    },
    {
      files: ["**/foundation/i18n/src/**"],
      rules: forbidImports(
        `^(@tanstack/|@clerk/|@modelcontextprotocol/|${serverLibraries})`,
        allowImports(translationImports, translationSetupImports),
      ),
    },
    {
      files: ["**/foundation/i18n/src/index.tsx"],
      rules: forbidImports(`^(@tanstack/|@clerk/|@modelcontextprotocol/|${serverLibraries})`, [
        ...allowImports(reactAriaImports, translationImports, translationSetupImports),
        reactAriaLocaleImports,
      ]),
    },
    {
      files: ["**/capabilities/*/ai/src/**", "**/foundation/ai/src/**"],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`),
    },
    {
      files: ["**/interfaces/mcp/src/**"],
      rules: forbidImports("^(drizzle-orm(/|$)|pg$|react($|/|-)|i18next($|/))", [
        ...restrictedImports,
        {
          group: ["@tanstack/**", "!@tanstack/ai-mcp", "!@tanstack/ai-mcp/server"],
          message: "The MCP interface uses TanStack AI for MCP transport.",
        },
      ]),
    },
    {
      files: ["**/interfaces/site/src/**"],
      rules: forbidImports(
        "^(@clerk/|@tanstack/react-start|@modelcontextprotocol/|drizzle-orm(/|$)|pg$|node:)",
      ),
    },
    {
      files: [
        "**/interfaces/product/src/**",
        "**/interfaces/admin/src/**",
        "**/capabilities/*/web/src/**",
      ],
      rules: forbidImports(webImports),
    },
    {
      files: [
        "**/interfaces/{product,admin}/src/features/*/views/**",
        "**/capabilities/*/web/src/views/**",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...restrictedImports,
              {
                regex: "^@tanstack/(query-core|react-start)($|/)",
                message: "Views use workflow controllers; data access belongs in data/.",
              },
              {
                regex: "^@tanstack/react-router$",
                importNames: ["useNavigate", "useRouter"],
                message:
                  "Navigation after an action belongs in its controller or composition entry.",
              },
              { regex: webImports, message: "Server infrastructure belongs outside web views." },
            ],
          },
        ],
      },
    },
    {
      files: [
        "**/interfaces/{product,admin}/src/features/*/controllers/**",
        "**/capabilities/*/web/src/controllers/**",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...restrictedImports,
              {
                regex: "^(@merit/ui/|@tanstack/react-start($|/))",
                message:
                  "Controllers own workflow state; rendering belongs in views/ and transport in data/.",
              },
              {
                regex: "^@tanstack/react-query$",
                importNames: [
                  "QueryClient",
                  "useQueryClient",
                  "useQuery",
                  "useSuspenseQuery",
                  "queryOptions",
                ],
                message:
                  "Controllers receive data operations; query definitions and cache access belong in data/.",
              },
              {
                regex: webImports,
                message: "Server infrastructure belongs outside web controllers.",
              },
            ],
          },
        ],
      },
    },
    {
      files: [
        "**/interfaces/{product,admin}/src/features/*/contracts.ts",
        "**/interfaces/{product,admin}/src/features/*/contracts/**",
        "**/capabilities/*/web/src/contracts/**",
        "**/capabilities/*/web/src/contracts.ts",
      ],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`),
    },
    {
      files: [
        "**/interfaces/{product,admin}/src/features/**/*.{test,stories,fixtures,story-fixtures}.{ts,tsx}",
        "**/interfaces/{product,admin}/src/features/**/testing.ts",
        "**/interfaces/{product,admin}/src/features/**/{testing,tests}/**",
        "**/capabilities/*/web/src/**/*.{test,stories,fixtures,story-fixtures}.{ts,tsx}",
        "**/capabilities/*/web/src/**/testing.ts",
        "**/capabilities/*/web/src/**/{testing,tests}/**",
      ],
      rules: forbidImports(webImports),
    },
    {
      files: [
        "**/app/src/server/http/middleware.ts",
        "**/app/src/shell/account-provider.tsx",
        "**/interfaces/admin/src/app/account.tsx",
        "**/interfaces/product/src/routes/app/sign-in.tsx",
        "**/interfaces/product/src/app/workspace-account.tsx",
      ],
      rules: forbidImports(webImports, allowImports(clerkImports)),
    },
    {
      files: ["**/foundation/auth/src/session.ts"],
      rules: importRules(allowImports(clerkImports)),
    },
    {
      files: [
        "**/foundation/analytics/src/posthog.ts",
        "**/foundation/analytics/src/posthog.test.ts",
        "**/foundation/analytics/src/posthog-client.test.tsx",
        "**/foundation/analytics/src/posthog-remote-config.test.tsx",
      ],
      rules: importRules(allowImports(posthogImports)),
    },
    {
      files: ["**/foundation/money/**"],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`, restrictedImports),
    },
    {
      files: ["**/foundation/dates/**"],
      rules: forbidImports(`^(${frameworks}|${serverLibraries})`, allowImports(dateImports)),
    },
    {
      files: ["**/foundation/crypto/src/**"],
      rules: importRules(allowImports(cryptoHashImports)),
    },
    {
      // Last, so it replaces the rules of the source area the workflow module sits in.
      files: ["**/*.workflow.ts"],
      rules: importRules([...restrictedImports, workflowModuleImports]),
    },
  ],
} satisfies NonNullable<UserConfig["lint"]>;
