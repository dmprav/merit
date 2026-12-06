import type { DependenciesPolicy } from "eslint-plugin-boundaries";

import { forbid, permitServer, anyBusiness, business } from "./policy-selectors.ts";

// Match the consumer, public specifier, and resolved provider role. Later policies can still deny an import.
export const serverImports: DependenciesPolicy[] = [
  // Narrow the writer even for test and same-package imports.
  forbid(
    undefined,
    { element: { path: "capabilities/audit/business" } },
    "Import the shared audit writer only from a capability's command persistence audit-events.ts.",
    { source: "@merit/audit/server/record" },
  ),
  permitServer(
    { file: { path: "capabilities/*/business/src/server/persistence/commands/audit-events.ts" } },
    "@merit/audit/server/record",
    business("audit", "integrations"),
  ),
  permitServer(anyBusiness("queries"), "@merit/audit/server/read", business("audit", "reading")),
  // Persistence reads across capabilities through owned schema, scope, and projections.
  permitServer(
    anyBusiness("{command,query,shared}-persistence"),
    "@merit/*/{schema,scope}",
    anyBusiness("shared-persistence"),
  ),
  permitServer(
    business("grantmaking", "demo"),
    "@merit/*/scope",
    anyBusiness("shared-persistence"),
  ),
  permitServer(anyBusiness("shared-persistence"), "@merit/access/scope", {
    file: {
      path: "capabilities/access/src/persistence/scope.ts",
      categories: { anyOf: ["access-persistence"] },
    },
  }),
  permitServer(
    anyBusiness("{commands,queries}"),
    "@merit/organizations/transactions",
    business("organizations", "shared-persistence"),
  ),
  permitServer(
    anyBusiness("command-persistence"),
    "@merit/organizations/locks",
    business("organizations", "command-persistence"),
  ),
  permitServer(
    business("contacts", "grant-work"),
    "@merit/organizations/locks",
    business("organizations", "command-persistence"),
    "type",
  ),
  permitServer(
    business("{applications,reviews}", "command-persistence"),
    "@merit/rounds/locks",
    business("rounds", "command-persistence"),
  ),
  permitServer(
    business("reviews", "command-persistence"),
    "@merit/applications/locks",
    business("applications", "command-persistence"),
  ),
  permitServer(anyBusiness("commands"), "@merit/*/locks", anyBusiness("command-persistence")),
  permitServer(
    anyBusiness("{commands,queries,command-persistence,integrations}"),
    "@merit/*/server/grant-work",
    anyBusiness("grant-work"),
    "type",
  ),
  permitServer(
    business("{applications,reviews}", "commands"),
    "@merit/contacts/scope",
    business("contacts", "shared-persistence"),
  ),
  permitServer(
    business("grantmaking", "queries"),
    "@merit/rounds/readers",
    business("rounds", "query-persistence"),
  ),
  permitServer(
    business("grantmaking", "shared-persistence"),
    "@merit/reviews/{readers,participation-schema}",
    business("reviews", "shared-persistence"),
  ),
  permitServer(
    business("grantmaking", "{queries,demo}"),
    "@merit/applications/history",
    business("applications", "shared-persistence"),
  ),
  permitServer(
    business("grantmaking", "{command-persistence,demo}"),
    "@merit/*/server/demo",
    anyBusiness("demo", "organizations"),
  ),
  // Application assembly wires service implementations, lifecycle integrations, and demo seeding.
  permitServer(
    { file: { path: "app/src/server/services.server.ts" } },
    "@merit/*/server",
    anyBusiness("assembly"),
  ),
  // Operator cleanup reclaims application files through their owner's maintenance command.
  permitServer(
    { file: { path: "app/src/server/demo/demo-cleanup.server.ts" } },
    "@merit/applications/server/maintenance",
    { file: { path: "capabilities/applications/business/src/server/commands/reclaim-files.ts" } },
  ),
  permitServer(
    {
      file: {
        path: ["app/src/server/background-work.server.ts", "app/src/worker/activities.ts"],
      },
    },
    "@merit/reviews/server",
    business("reviews", "assembly"),
  ),
  permitServer(
    {
      file: {
        path: ["app/src/server/background-work.server.ts", "app/src/worker/activities.ts"],
      },
    },
    "@merit/organizations/server",
    business("organizations", "assembly"),
  ),
  // The worker bundles each capability's workflow module from its own entry.
  permitServer(
    { file: { path: "app/src/worker/workflows.workflow.ts" } },
    "@merit/assistant/server/workflow",
    {
      file: {
        path: "capabilities/assistant/business/src/server/assistant-conversation.workflow.ts",
      },
    },
  ),
  permitServer(
    { file: { path: "app/src/worker/workflows.workflow.ts" } },
    "@merit/reviews/server/workflow/ai-review",
    { file: { path: "capabilities/reviews/business/src/server/ai-review.workflow.ts" } },
  ),
  permitServer(
    { file: { path: "app/src/worker/workflows.workflow.ts" } },
    "@merit/reviews/server/workflow",
    { file: { path: "capabilities/reviews/business/src/server/reviewer-message.workflow.ts" } },
  ),
  permitServer(
    { file: { path: "app/src/worker/workflows.workflow.ts" } },
    "@merit/organizations/server/workflow",
    {
      file: {
        path: "capabilities/organizations/business/src/server/organization-invitation.workflow.ts",
      },
    },
  ),
  permitServer(
    { file: { path: "app/src/server/ai-providers/ai-provider-attempt.server.ts" } },
    "@merit/organizations/server/provider-attempts",
    business("organizations", "command-persistence"),
  ),
  permitServer(
    { file: { path: "app/src/server/assistant/host.server.ts" } },
    "@merit/assistant/server",
    business("assistant", "assembly"),
  ),
  // The reconciliation activity hands off pending conversations through Assistant's assembly.
  permitServer(
    { file: { path: "app/src/worker/activities.ts" } },
    "@merit/assistant/server",
    business("assistant", "assembly"),
  ),
  permitServer(
    { file: { path: "app/src/worker/assistant-activities.ts" } },
    "@merit/assistant/server",
    business("assistant", "assembly"),
    "type",
  ),
  permitServer(
    { file: { path: "app/src/server/assistant/host.server.ts" } },
    "@merit/assistant/server/store",
    business("assistant", "command-persistence"),
  ),
  permitServer(
    business("assistant", "{command-persistence,shared-persistence}"),
    "@merit/organizations/server/ai-consent",
    business("organizations", "ai-consent"),
  ),
  permitServer(
    business("assistant", "command-persistence"),
    "@merit/organizations/transactions",
    business("organizations", "shared-persistence"),
  ),
  permitServer(
    business("assistant", "command-persistence"),
    "@merit/organizations/provider-admission",
    business("organizations", "shared-persistence"),
  ),
  permitServer(
    business("reviews", "command-persistence"),
    "@merit/organizations/provider-admission",
    business("organizations", "shared-persistence"),
  ),
  permitServer(
    { file: { path: "app/src/server/assistant/host.server.ts" } },
    "@merit/reviews/server/delivery",
    business("reviews", "delivery"),
  ),
  // Lifecycle work comes from the capability that owns the records; composition supplies none.
  permitServer(
    { file: { path: "app/src/server/services.server.ts" } },
    "@merit/*/server/integrations",
    anyBusiness("integrations", "grantmaking"),
  ),
  permitServer(
    {
      file: {
        path: [
          "app/src/server/demo/demo.server.ts",
          "app/src/server/demo/demo-workspace.server.ts",
        ],
      },
    },
    "@merit/grantmaking/server",
    business("grantmaking", "assembly"),
  ),
  permitServer(
    {
      file: {
        path: [
          "app/src/server/demo/demo.server.ts",
          "app/src/server/demo/demo-workspace.server.ts",
          "app/src/server/demo/demo-cleanup.server.ts",
        ],
      },
    },
    "@merit/*/server/demo",
    anyBusiness("demo"),
  ),
];
