import type { DependenciesPolicy, DependencyKind } from "eslint-plugin-boundaries";

export const category = (pattern: string, noneOf: string[] = []) => ({
  file: { categories: { anyOf: [pattern], noneOf } },
});

export const forbid = (
  from: DependenciesPolicy["from"],
  to: DependenciesPolicy["to"],
  message: string,
  dependency?: DependenciesPolicy["dependency"],
): DependenciesPolicy => ({ from, disallow: { to }, message, dependency });

export const permitServer = (
  from: DependenciesPolicy["from"],
  source: string,
  to: DependenciesPolicy["to"],
  kind?: DependencyKind,
): DependenciesPolicy => ({ from, dependency: { source, kind }, allow: { to } });

// Common roles are scoped to the importing package; only exceptional source roles name a capability.
export const businessRoles: Record<string, [pattern: string, allowed: string]> = {
  domain: ["domain/**", "domain"],
  "grant-work": ["server/grant-work.ts", "domain"],
  api: ["api/**", "{domain,api}"],
  commands: [
    "server/commands/**",
    "{domain,api,commands,command-persistence,shared-persistence,support,grant-work}",
  ],
  queries: [
    "server/queries/**",
    "{domain,api,queries,query-persistence,shared-persistence,support,grant-work}",
  ],
  "command-persistence": [
    "server/persistence/commands/**",
    "{domain,command-persistence,shared-persistence,grant-work}",
  ],
  "query-persistence": [
    "server/persistence/queries/**",
    "{domain,query-persistence,shared-persistence}",
  ],
  "shared-persistence": ["server/persistence/*.ts", "{domain,shared-persistence}"],
  workflow: ["server/*.workflow.ts", "{domain,api,commands,workflow}"],
  assembly: ["server/{index,service}.ts", "{api,commands,queries,assembly,support,grant-work}"],
  integrations: [
    "server/integrations.ts",
    "{domain,command-persistence,query-persistence,shared-persistence}",
  ],
  reading: ["server/read.ts", "{domain,queries,query-persistence,shared-persistence}"],
  "ai-consent": ["server/ai-consent.ts", "{domain,command-persistence,shared-persistence}"],
  delivery: ["server/delivery.ts", "{api,commands}"],
  demo: ["server/demo.ts", "{domain,examples,command-persistence,shared-persistence}"],
  examples: ["examples/**", "{domain,api,examples}"],
};

export const business = (name: string, role: string) => ({
  element: { path: `capabilities/${name}/business` },
  ...category(`business-${role}`),
});

export const anyBusiness = (role: string, excludedCapability?: string) => ({
  element: {
    type: "business",
    ...(excludedCapability ? { path: `!capabilities/${excludedCapability}/business` } : {}),
  },
  ...category(`business-${role}`),
});

export const pureBusiness = {
  element: { type: "business" },
  ...category("pure", ["test"]),
};
export const serverImplementation = category("server", ["pure"]);
export const workflowModule = category("workflow");
export const infrastructure = category("{server,browser}", ["pure"]);
