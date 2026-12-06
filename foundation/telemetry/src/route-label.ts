export type RouteSurface = "site" | "product" | "admin" | "mcp" | "other";

export type RouteDescriptor = {
  route: string;
  surface: RouteSurface;
};

/**
 * Route patterns analytics may record. Parameters name what they redact, and any
 * path matching none of them is recorded as `/*other`.
 */
const pageRoutes = [
  "/",
  "/privacy",
  "/demo",
  "/demo/workshop-saturdays",
  "/docs",
  "/docs/applications",
  "/docs/contacts",
  "/docs/decisions",
  "/docs/mcp",
  "/docs/quickstart",
  "/docs/recommendations",
  "/docs/reviews",
  "/docs/rounds",
  "/docs/team",
  "/docs/workspaces",
  "/invitations/:token",
  "/app",
  "/app/sign-in",
  "/app/:workspace",
  "/app/:workspace/activity",
  "/app/:workspace/applications",
  "/app/:workspace/applications/:application",
  "/app/:workspace/contacts",
  "/app/:workspace/contacts/:contact",
  "/app/:workspace/rounds",
  "/app/:workspace/rounds/:round",
  "/app/:workspace/settings",
  "/app/:workspace/settings/members",
  "/app/:workspace/work",
  "/app/:workspace/work/:assignment",
  "/admin",
  "/admin/access-requests",
  "/admin/organizations",
  "/admin/organizations/:organization",
].map((route) => ({ route, segments: route.split("/").filter(Boolean) }));

const pathSegments = (value: string) =>
  value
    .replace(/[?#].*$/su, "")
    .toLowerCase()
    .split("/")
    .filter(Boolean);

const matchesRoute = (pattern: string[], segments: string[]) =>
  pattern.length === segments.length &&
  pattern.every((part, index) => part.startsWith(":") || part === segments[index]);

const matchRoute = (routes: typeof pageRoutes, segments: string[]) =>
  routes.find(({ segments: pattern }) => matchesRoute(pattern, segments))?.route;

export const sanitizeAnalyticsPath = (value: string) =>
  matchRoute(pageRoutes, pathSegments(value)) ?? "/*other";

const httpOnlyRoutes = [
  "/api/application-pdfs/:workspace",
  "/api/assistant/:workspace",
  "/mcp/workspace",
  "/.well-known/oauth-protected-resource/mcp/workspace",
].map((route) => ({ route, segments: route.split("/").filter(Boolean) }));

/** Classify requests using only allowlisted templates and bounded fallback labels. */
export const describeHttpRoute = (pathname: string): RouteDescriptor => {
  const segments = pathSegments(pathname);
  const route = matchRoute(pageRoutes, segments) ?? matchRoute(httpOnlyRoutes, segments);
  const [root] = segments;
  if (root === "app") {
    return { route: route ?? "/app/:workspace/*", surface: "product" };
  }
  if (root === "admin") {
    return { route: route ?? "/admin/*", surface: "admin" };
  }
  if (root === "_serverfn") {
    return { route: "/_serverFn/:fn", surface: "product" };
  }
  if (!route) {
    return { route: "/*other", surface: "other" };
  }
  if (root === "invitations" || root === "api") {
    return { route, surface: "product" };
  }
  if (root === "mcp" || root === ".well-known") {
    return { route, surface: "mcp" };
  }
  return { route, surface: "site" };
};
