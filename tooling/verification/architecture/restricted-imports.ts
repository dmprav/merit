export const reactAriaImports = {
  regex: "^(react-aria(-components)?($|/)|@react-aria/)",
  message: "React Aria belongs in foundation/ui. Use @merit/ui components instead.",
};
export const reactAriaLocaleImports = {
  group: [
    "react-aria",
    "react-aria/**",
    "react-aria-components",
    "react-aria-components/**",
    "@react-aria/**",
    "!react-aria-components/I18nProvider",
  ],
  message: "Only the React Aria locale provider belongs here; controls belong in foundation/ui.",
};
export const formImports = {
  regex: "^@tanstack/(react-form|form-core)($|/)",
  message: "TanStack Form belongs in foundation/forms. Use @merit/forms instead.",
};
export const tableImports = {
  regex: "^@tanstack/(react-table|table-core)($|/)",
  message: "TanStack Table belongs in foundation/tables. Use @merit/tables instead.",
};
export const clerkImports = {
  regex: "^@clerk/",
  message:
    "Use Merit identity interfaces. Clerk belongs in the auth package and web auth adapters.",
};
export const processImports = {
  regex: "^(node:)?process$",
  message: "Read server environment in host wiring and pass configuration explicitly.",
};
export const cryptoHashImports = {
  regex: "^(node:)?crypto$",
  importNames: ["createHash", "hash", "default"],
  message: "Use sha256Hex from @merit/crypto or sha256HexSync from @merit/crypto/node.",
};
export const translationImports = {
  regex: "^i18next($|/)",
  allowTypeImports: true,
  message:
    "Translation instances belong in foundation/i18n. Use react-i18next hooks or @merit/i18n.",
};
export const translationSetupImports = {
  regex: "^react-i18next($|/)",
  importNames: ["I18nextProvider", "initReactI18next", "getI18n", "setI18n"],
  allowTypeImports: true,
  message: "Translation setup belongs in foundation/i18n. Use @merit/i18n providers.",
};
export const dateImports = {
  regex: "^@internationalized/date($|/)",
  message: "Date operations belong in @merit/dates. Use its public API.",
};
export const telemetryImports = {
  regex: "^@opentelemetry/",
  message: "OpenTelemetry setup belongs in foundation/telemetry. Use @merit/telemetry instead.",
};
export const posthogImports = {
  regex: "^posthog-js($|/)",
  message: "PostHog belongs in foundation/analytics. Use @merit/analytics instead.",
};
export const temporalImports = {
  regex: "^@temporalio/(client|worker|proto)($|/)",
  message:
    "Temporal connections, clients, workers, and codecs belong in foundation/workflows. Use @merit/workflows instead.",
};
const temporalTestingImports = {
  regex: "^@temporalio/testing($|/)",
  message:
    "@temporalio/testing downloads an unpinned Temporal server. Test against the Compose service with @merit/workflows/testing.",
};
export const workflowModuleImports = {
  group: ["**", "!@temporalio/workflow", "!./**", "!../**", "!@merit/**"],
  message:
    "Workflow code is deterministic and sandboxed. It may import only @temporalio/workflow and pure code.",
};
export const restrictedImports = [
  dateImports,
  temporalImports,
  temporalTestingImports,
  telemetryImports,
  posthogImports,
  reactAriaImports,
  formImports,
  tableImports,
  clerkImports,
  processImports,
  cryptoHashImports,
  translationImports,
  translationSetupImports,
];

export const allowImports = (...allowed: (typeof restrictedImports)[number][]) =>
  restrictedImports.filter((pattern) => !allowed.includes(pattern));

export const webImports = "^(drizzle-orm|pg)(/|$)|^@modelcontextprotocol/";

export const importRules = (
  patterns: (
    | (typeof restrictedImports)[number]
    | typeof reactAriaLocaleImports
  )[] = restrictedImports,
): Record<string, ["error", { patterns: typeof patterns }]> => ({
  "no-restricted-imports": ["error", { patterns }],
});

export const forbidImports = (
  regex: string,
  patterns: Parameters<typeof importRules>[0] = restrictedImports,
) =>
  importRules([
    ...patterns,
    {
      regex,
      message:
        "This library belongs outside this source area. See docs/foundations/architecture.md.",
    },
  ]);

export const frameworks = "@tanstack/|@clerk/|@modelcontextprotocol/|react($|/|-)|i18next($|/)";
export const serverLibraries = "drizzle-orm(/|$)|pg$|node:";
