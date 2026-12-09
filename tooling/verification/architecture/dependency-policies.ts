import {
  forbid,
  pureBusiness,
  category,
  serverImplementation,
  infrastructure,
  businessRoles,
  business,
  workflowModule,
} from "./policy-selectors.ts";
import { serverImports } from "./server-imports.ts";

// A capability can depend only on earlier groups. Peers own independent parts of grant work.
const capabilityGroups = [
  ["organizations"],
  ["contacts"],
  ["rounds"],
  ["applications"],
  ["reviews", "recommendations", "decisions"],
  ["grantmaking"],
  ["assistant"],
];

const directionRules = capabilityGroups.flatMap((group, index) =>
  group.flatMap((from) => {
    const targets = capabilityGroups
      .slice(index)
      .flat()
      .filter((name) => name !== from);
    if (targets.length === 0) {
      return [];
    }
    return forbid(
      {
        element: { path: `capabilities/${from}/*` },
        file: { categories: { noneOf: ["composition-test"] } },
      },
      { element: { path: targets.map((name) => `capabilities/${name}/*`) } },
      "Capability server imports require an approved consumer and public entry.",
    );
  }),
);

const layerDependencies = {
  foundation: ["foundation"],
  business: ["business", "foundation"],
  ai: ["ai", "business", "foundation"],
  web: ["web", "business", "foundation"],
  interface: ["ai", "business", "foundation", "web"],
  app: ["ai", "business", "foundation", "interface", "web"],
  tooling: ["ai", "app", "business", "foundation", "interface", "web"],
};

const businessOutsidePersistence = {
  element: { path: "capabilities/*/business" },
  file: {
    path: "!capabilities/*/business/src/server/persistence/**",
    categories: { anyOf: ["server"], noneOf: ["test"] },
  },
};

const transportFreeOperations = {
  file: {
    path: "app/src/server/{assistant/operations,application-pdfs/upload}.server.ts",
  },
};

// Policies are ordered: later matching permissions or restrictions win.
export const policies = [
  { allow: { to: { module: { origin: ["external", "core"] } } } },
  { allow: { to: { element: { path: "{{ from.element.path }}" } } } },
  ...Object.entries(layerDependencies).map(([type, dependencies]) => ({
    from: { element: { type } },
    allow: { to: { element: { type: dependencies } } },
  })),
  {
    from: category("tooling"),
    allow: { to: [{ element: { type: "tooling" } }, category("tooling")] },
  },
  { from: { element: { type: "tooling" } }, allow: { to: category("tooling") } },
  forbid(
    businessOutsidePersistence,
    { module: { origin: "external" } },
    "Drizzle belongs in business persistence.",
    { source: "drizzle-orm{,/**}" },
  ),
  forbid(
    pureBusiness,
    { module: { origin: "local" }, element: { path: "!{{ from.element.path }}" } },
    "Pure business code may use only approved browser-safe dependencies.",
  ),
  {
    from: pureBusiness,
    allow: {
      to: [
        { element: { type: "foundation" }, ...category("pure") },
        { element: { type: "business" }, ...category("pure", ["business-examples"]) },
      ],
    },
  },
  forbid(
    pureBusiness,
    { module: { origin: ["external", "core"] } },
    "Pure business code may use only approved browser-safe dependencies.",
    { source: "!zod{,/**}" },
  ),
  forbid(
    undefined,
    {
      element: { type: "business", path: "!{{ from.element.path }}" },
      ...serverImplementation,
    },
    "Capability server imports require an approved consumer and public entry.",
  ),
  {
    from: category("composition-test"),
    allow: { to: { element: { type: "business" }, ...serverImplementation } },
  },
  ...serverImports,
  forbid(
    businessOutsidePersistence,
    {
      file: {
        path: "capabilities/*/business/src/server/persistence/**/{schema,*-schema,*-tables}.ts",
      },
    },
    "Business persistence schemas can only be imported from persistence.",
  ),
  forbid(
    {
      element: { path: ["capabilities/access", "capabilities/audit/business"] },
      file: { categories: { noneOf: ["composition-test"] } },
    },
    { element: { type: "business", path: "!{{ from.element.path }}" } },
    "Capability server imports require an approved consumer and public entry.",
  ),
  forbid(
    { element: { type: "foundation" } },
    { element: { type: ["ai", "business", "web", "interface", "app"] } },
    "Foundation cannot depend on capabilities or application code.",
  ),
  forbid(
    { element: { type: ["ai", "business", "web"] } },
    { element: { type: ["interface", "app"] } },
    "Capabilities cannot depend on interfaces or application assembly.",
  ),
  forbid(
    { element: { type: "business" } },
    { element: { type: "ai" } },
    "Business capabilities cannot depend on AI tools.",
  ),
  forbid(
    { element: { type: "ai" } },
    { element: { type: "web" } },
    "AI tools use business contracts and receive operations from their caller.",
  ),
  forbid(
    { element: { type: "business" } },
    { element: { type: "web" } },
    "Business code cannot depend on web code.",
  ),
  forbid(
    { element: { type: "interface" } },
    { element: { type: "app" } },
    "Interfaces cannot depend on application assembly.",
  ),
  forbid(
    { element: { type: "interface" } },
    { element: { type: "interface", path: "!{{ from.element.path }}" } },
    "Interfaces cannot depend on other interfaces.",
  ),
  forbid(
    category("pure", ["test"]),
    infrastructure,
    "Business rules and contracts cannot depend on UI or infrastructure.",
  ),
  forbid(
    { element: { path: "interfaces/emails" } },
    infrastructure,
    "Email presentation cannot depend on business operations or browser UI.",
  ),
  forbid(
    category("browser", ["test", "transport"]),
    serverImplementation,
    "Browser code cannot import server implementation.",
  ),
  forbid(
    category("web-view", ["test"]),
    { module: { origin: "external" } },
    "Views present workflow state; transport and query caches belong to data adapters.",
    { source: "@tanstack/react-query{,/**}" },
  ),
  forbid(
    category("{web-view,web-controller}", ["test"]),
    category("{web-data,transport}"),
    "Views and controllers receive operations through contracts, not concrete data adapters.",
  ),
  forbid(
    category("web-controller", ["test"]),
    category("web-view"),
    "Controllers cannot depend on presentation.",
  ),
  forbid(
    category("web-data", ["test"]),
    category("{web-view,web-controller}"),
    "Data adapters cannot depend on views or controllers.",
  ),
  // Capability direction takes precedence over general layer rules.
  ...directionRules,
  forbid(
    {
      element: {
        path: "capabilities/{rounds,applications,reviews,recommendations,decisions}/{business,web}",
      },
    },
    {
      element: { path: "capabilities/grantmaking/business" },
      ...category("{business-examples,business-demo,test}"),
    },
    "Use capability-owned test fixtures. Combined grantmaking fixtures belong in composition.",
  ),
  ...Object.entries(businessRoles).map(([role, [, allowed]]) =>
    forbid(
      category(`business-${role}`, ["test"]),
      {
        element: { path: "{{ from.element.path }}" },
        file: { categories: { noneOf: [`business-${allowed}`] } },
      },
      `Business ${role} cannot depend on this source role.`,
    ),
  ),
  {
    from: business("{rounds,applications}", "grant-work"),
    dependency: { kind: "type", source: "./persistence/commands/locks" },
    allow: {
      to: {
        element: { path: "{{ from.element.path }}" },
        ...category("business-command-persistence"),
      },
    },
  },
  forbid(
    {
      element: { path: "capabilities/organizations/business" },
      ...category("business-support", ["test"]),
    },
    {
      element: { path: "{{ from.element.path }}" },
      file: { categories: { noneOf: ["business-{domain,api,support}"] } },
    },
    "Business support cannot depend on this source role.",
  ),
  {
    from: { file: { path: "capabilities/organizations/business/src/server/dependencies.ts" } },
    dependency: { kind: "type", source: "./persistence/commands/locks" },
    allow: {
      to: {
        element: { path: "{{ from.element.path }}" },
        ...category("business-command-persistence"),
      },
    },
  },
  forbid(
    {
      file: { categories: { noneOf: ["test", "tooling"] } },
      element: { type: "!tooling" },
    },
    [category("{test,tooling}"), { element: { type: "tooling" } }],
    "Production code cannot depend on tests or tooling.",
  ),
  forbid(
    { file: { path: ["app/src/server.ts", "app/src/server/**"] } },
    { file: { path: "app/src/worker/**" } },
    "Application server code uses shared workflow contracts and settings instead of worker implementation.",
  ),
  forbid(
    { file: { path: "app/src/{server,worker}/**" } },
    { module: { origin: "external" } },
    "Application server and worker code use owned database interfaces.",
    { source: "{drizzle-orm,pg}{,/**}" },
  ),
  forbid(
    {
      file: {
        path: "app/src/!(server/demo/**|server/web-runtime.server.ts|server/mcp.server.ts)",
      },
    },
    { file: { path: "app/src/server/demo/**" } },
    "Demo implementation is private to demo modules and their runtime entry points.",
  ),
  forbid(
    { file: { path: "app/src/server/!(demo/**)" } },
    { module: { origin: ["local", "external"] } },
    "Application server code accesses capability demo entries through app demo modules.",
    { source: "@merit/*/server/demo" },
  ),
  forbid(
    transportFreeOperations,
    { file: { path: ["**/http.server.ts", "app/src/server/http/**"] } },
    "Transport-free operations cannot depend on HTTP adapters or React Start.",
  ),
  forbid(
    transportFreeOperations,
    { module: { origin: "external" } },
    "Transport-free operations cannot depend on HTTP adapters or React Start.",
    { source: "@tanstack/react-start{,/**}" },
  ),
  // Workflow code replays deterministically in a sandbox: no Node.js, database, or server entries.
  forbid(
    workflowModule,
    { module: { origin: ["external", "core"] } },
    "Workflow code is deterministic and sandboxed. It may import only @temporalio/workflow and pure code.",
    { source: "!@temporalio/workflow" },
  ),
  forbid(
    workflowModule,
    { module: { origin: "local" }, file: { categories: { noneOf: ["pure", "workflow"] } } },
    "Workflow code is deterministic and sandboxed. It may import only @temporalio/workflow and pure code.",
    { kind: "value" },
  ),
  forbid(
    { element: { type: "!tooling" }, file: { categories: { noneOf: ["tooling"] } } },
    { module: { origin: "local" }, element: { path: "!{{ from.element.path }}" } },
    "Cross-package imports must use public @merit exports.",
    { source: "!@merit/**" },
  ),
  {
    from: category("test"),
    allow: { to: { element: { type: "tooling" } } },
    message: "Tests may use repository test harnesses.",
  },
];
