import { fileURLToPath } from "node:url";

import { defineConfig } from "vite-plus";

// Match the declaration itself, including exported arrow functions and types.
const separatedDeclaration = {
  selector: [
    "VariableDeclaration[declarations.0.init.type=/^(ArrowFunctionExpression|FunctionExpression)$/]",
    "FunctionDeclaration",
    "TSTypeAliasDeclaration",
    "TSInterfaceDeclaration",
    "ClassDeclaration",
    "ExportNamedDeclaration[declaration.declarations.0.init.type=/^(ArrowFunctionExpression|FunctionExpression)$/]",
    "ExportNamedDeclaration:has(> :matches(FunctionDeclaration, TSTypeAliasDeclaration, TSInterfaceDeclaration, ClassDeclaration))",
    "ExportDefaultDeclaration",
  ].join(", "),
};

export const lint = defineConfig({
  lint: {
    ignorePatterns: ["**/routeTree.gen.ts"],
    categories: { correctness: "error" },
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      {
        name: "playwright",
        specifier: fileURLToPath(import.meta.resolve("eslint-plugin-playwright")),
      },
      {
        name: "merit",
        specifier: fileURLToPath(new URL("./lint-suppressions.ts", import.meta.url)),
      },
      {
        name: "@stylistic",
        specifier: fileURLToPath(import.meta.resolve("@stylistic/eslint-plugin")),
      },
    ],
    rules: {
      "func-style": ["error", "expression", { overrides: { namedExports: "expression" } }],
      "prefer-arrow-callback": "error",
      "max-lines-per-function": [
        "error",
        { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      "max-params": ["error", 5],
      curly: ["error", "all"],
      "prefer-const": "error",
      "no-var": "error",
      "no-script-url": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "typescript/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      // JSX callbacks may own async pending/error state; React does not await them.
      "typescript/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "typescript/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      "typescript/no-explicit-any": "error",
      "typescript/no-unsafe-assignment": "error",
      "typescript/no-unsafe-argument": "error",
      "typescript/no-unsafe-call": "error",
      "typescript/no-unsafe-member-access": "error",
      "typescript/no-unsafe-return": "error",
      "typescript/no-non-null-assertion": "error",
      "typescript/no-unsafe-type-assertion": "error",
      "typescript/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
        },
      ],
      "unicorn/no-abusive-eslint-disable": "error",
      "merit/require-suppression-reason": "error",
      "merit/no-coverage-ignore": "error",
      "@stylistic/padding-line-between-statements": [
        "error",
        { blankLine: "always", prev: "import", next: "*" },
        { blankLine: "any", prev: "import", next: "import" },
        { blankLine: "always", prev: "*", next: separatedDeclaration },
        { blankLine: "always", prev: separatedDeclaration, next: "*" },
      ],
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    overrides: [
      {
        files: ["tooling/**/*.ts"],
        excludeFiles: [
          "tooling/git.ts",
          "tooling/agents/github.ts",
          "tooling/verification/verification-record.ts",
          "tooling/verification/scratch-repo.ts",
          "**/*.test.ts",
          "**/{tests,fixtures}/**",
        ],
        rules: { "merit/prefer-shared-tooling-clients": "error" },
      },
      {
        files: [
          "**/app/src/server/**/*.ts",
          "**/capabilities/*/{business,ai}/src/**/*.ts",
          "**/capabilities/access/src/**/*.ts",
          "**/foundation/{ai,analytics,auth,crypto,dates,db,http,identity,money,public-id,storage,telemetry,workflows}/src/**/*.ts",
        ],
        excludeFiles: [
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.ts",
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.server.ts",
          "**/{fixture,fixtures,mock,mocks,testing}.{ts,server.ts}",
          "**/{test,tests,__tests__,testing,fixture,fixtures,__fixtures__,mock,mocks,__mocks__}/**",
        ],
        rules: { "merit/no-boolean-flag-params": "error" },
      },
      {
        files: ["**/capabilities/*/ai/src/**/*.ts"],
        excludeFiles: [
          "**/*.{test,spec,integration,eval}.ts",
          "**/{tests,__tests__,testing,fixtures,__fixtures__,mocks,__mocks__}/**",
        ],
        rules: { "merit/no-raw-app-route-literals": "error" },
      },
      {
        files: [
          "app/src/**/*.{ts,tsx,mts,cts}",
          "{capabilities,foundation,interfaces}/**/*.{ts,tsx,mts,cts}",
        ],
        excludeFiles: [
          "**/*.{test,spec,integration,eval,story,stories,story-fixtures,fixture,fixtures,mock,mocks}.{ts,tsx,mts,cts}",
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.server.ts",
          "**/{fixture,fixtures,mock,mocks,testing}.{ts,tsx,mts,cts}",
          "**/{tests,__tests__,testing,stories,fixtures,__fixtures__,mocks,__mocks__}/**",
        ],
        rules: { "merit/max-contract-members": "error" },
      },
      {
        files: [
          "**/app/src/{server,worker}/**/*.ts",
          "**/capabilities/*/business/src/server/**/*.ts",
          "**/capabilities/*/ai/src/**/*.ts",
          "**/capabilities/access/src/**/*.ts",
          "**/foundation/{ai,auth,db,storage,workflows}/src/**/*.ts",
          "**/*.server.ts",
        ],
        excludeFiles: [
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.ts",
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.server.ts",
          "**/{fixture,fixtures,mock,mocks,testing}.{ts,server.ts}",
          "**/{tests,testing,fixtures,__fixtures__,mocks,__mocks__}/**",
        ],
        rules: { "merit/no-server-module-let": "error" },
      },
      {
        files: [
          "**/capabilities/*/business/src/server/**/*.ts",
          "**/capabilities/*/ai/src/**/*.ts",
          "**/app/src/server/**/*.ts",
          "**/interfaces/mcp/src/**/*.ts",
        ],
        excludeFiles: [
          "**/capabilities/{access,organizations}/**",
          "**/*.{test,spec,integration,eval,fixture,fixtures,mock,mocks}.{ts,server.ts}",
          "**/{fixture,fixtures,mock,mocks,testing}.{ts,server.ts}",
          "**/{tests,__tests__,testing,fixtures,__fixtures__,mocks,__mocks__}/**",
        ],
        rules: { "merit/no-hardcoded-membership-role-check": "error" },
      },
      {
        files: ["**/capabilities/*/business/src/server/persistence/**/*{schema,tables}.ts"],
        rules: { "merit/no-literal-check-list": "error" },
      },
      {
        // Sections owns the boundary between sections, so none opens with its own rule.
        files: [
          "capabilities/*/web/**/*.tsx",
          "interfaces/{product,admin}/**/*.tsx",
          "app/src/**/*.tsx",
          "foundation/ui/**/*.tsx",
        ],
        excludeFiles: ["**/*.{test,stories}.tsx"],
        rules: { "merit/no-leading-section-divider": "error" },
      },
      {
        // Product and admin headings come from the shared components, which follow the frame.
        files: [
          "capabilities/*/web/**/*.tsx",
          "interfaces/{product,admin}/**/*.tsx",
          "app/src/**/*.tsx",
        ],
        // Development-only tools sit outside the product, as they do for the style rules.
        excludeFiles: [
          "**/*.{test,stories,story-fixtures}.tsx",
          "**/{testing,tests,stories}/**",
          "**/testing.tsx",
          "app/src/development/**",
        ],
        rules: { "merit/no-raw-section-heading": "error" },
      },
      {
        files: ["**/*.spec.ts"],
        rules: {
          "merit/no-always-skipped-test": "error",
          "playwright/no-focused-test": "error",
          "playwright/no-identical-title": "error",
          "playwright/no-skipped-test": ["error", { allowConditional: true, disallowFixme: true }],
          "playwright/no-wait-for-timeout": "error",
        },
      },
      {
        files: ["**/*.{jsx,tsx}"],
        rules: {
          "max-lines-per-function": [
            "error",
            { max: 100, skipBlankLines: true, skipComments: true, IIFEs: true },
          ],
        },
      },
      {
        files: [
          "**/*.gen.ts",
          "**/*.d.ts",
          "**/*.{test,spec,stories,story-fixtures}.{ts,tsx}",
          "**/tests/**",
          "**/fixtures/**",
          "**/__fixtures__/**",
          "**/__mocks__/**",
        ],
        rules: {
          "max-lines-per-function": "off",
          "typescript/no-non-null-assertion": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      {
        files: [
          "{interfaces,foundation}/**/*.{ts,tsx}",
          "capabilities/*/web/**/*.{ts,tsx}",
          "app/src/**/*.{ts,tsx}",
        ],
        plugins: ["unicorn", "typescript", "oxc", "react", "jsx-a11y"],
        rules: {
          "react/rules-of-hooks": "error",
          "react/exhaustive-deps": "error",
          "react/jsx-key": "error",
          "react/jsx-no-duplicate-props": "error",
          "react/no-direct-mutation-state": "error",
          "react/no-danger": "error",
          "react/jsx-no-script-url": ["error", [{ name: "Link", props: ["href", "to"] }]],
          "react/iframe-missing-sandbox": "error",
          "jsx-a11y/alt-text": "error",
          "jsx-a11y/anchor-has-content": "error",
          "jsx-a11y/aria-props": "error",
          "jsx-a11y/aria-proptypes": "error",
          "jsx-a11y/aria-unsupported-elements": "error",
          "jsx-a11y/heading-has-content": "error",
          "jsx-a11y/html-has-lang": "error",
          "jsx-a11y/iframe-has-title": "error",
          "jsx-a11y/role-has-required-aria-props": "error",
          "jsx-a11y/role-supports-aria-props": "error",
          "jsx-a11y/click-events-have-key-events": "error",
          "jsx-a11y/no-static-element-interactions": "error",
        },
      },
      {
        files: ["**/*.test.{ts,tsx}", "tooling/testing/ui/**/*.{ts,tsx}"],
        rules: { "merit/prefer-shared-fake-timer-wait": "error" },
      },
      {
        files: ["**/*.test.{ts,tsx}", "**/*.integration.ts", "**/*.eval.ts"],
        plugins: ["unicorn", "typescript", "oxc", "vitest"],
        rules: {
          // Helpers and custom fixtures are valid assertion owners; mocks may infer their types.
          "vitest/no-standalone-expect": "off",
          "vitest/require-mock-type-parameters": "off",
          "vitest/require-to-throw-message": "off",
          // The native rule misidentifies implicitly returned expect.poll chains.
          "vitest/require-awaited-expect-poll": "off",
          "vitest/no-focused-tests": "error",
          "vitest/no-disabled-tests": "error",
          "vitest/no-commented-out-tests": "error",
          "merit/no-fixture-test-modifiers": "error",
          "vitest/valid-expect": ["error", { maxArgs: 2 }],
          "vitest/valid-describe-callback": "error",
          "vitest/no-identical-title": "error",
          // Parameterized scenarios and optional UI states legitimately have conditional assertions.
          "vitest/no-conditional-expect": "off",
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
}).lint;
