export const docsGroups = ["start", "work", "team", "integrations"] as const;

export const docsPages = {
  overview: { to: "/docs", group: "start" },
  quickstart: { to: "/docs/quickstart", group: "start" },
  workspaces: { to: "/docs/workspaces", group: "start" },
  rounds: { to: "/docs/rounds", group: "work" },
  applications: { to: "/docs/applications", group: "work" },
  contacts: { to: "/docs/contacts", group: "work" },
  reviews: { to: "/docs/reviews", group: "work" },
  recommendations: { to: "/docs/recommendations", group: "work" },
  decisions: { to: "/docs/decisions", group: "work" },
  team: { to: "/docs/team", group: "team" },
  mcp: { to: "/docs/mcp", group: "integrations" },
} as const satisfies Record<string, { to: string; group: (typeof docsGroups)[number] }>;

export type DocsPage = keyof typeof docsPages;

const docsPageOrder = [
  "overview",
  "quickstart",
  "workspaces",
  "rounds",
  "applications",
  "contacts",
  "reviews",
  "recommendations",
  "decisions",
  "team",
  "mcp",
] as const satisfies readonly DocsPage[];

export const docsGroupPages = (group: (typeof docsGroups)[number]): DocsPage[] =>
  docsPageOrder.filter((id) => docsPages[id].group === group);
