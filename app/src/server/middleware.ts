import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createMiddleware } from "@tanstack/react-start";

export const createWebAuthentication = (
  origin: string,
  { browserPublishableKey, secretKey }: { browserPublishableKey?: string; secretKey: string },
) => {
  if (!browserPublishableKey) {
    return undefined;
  }
  const authenticate = clerkMiddleware({
    authorizedParties: [origin],
    publishableKey: browserPublishableKey,
    secretKey,
  }).options.server;
  if (!authenticate) {
    throw new Error("Clerk middleware did not provide a server handler.");
  }
  return authenticate;
};

// Request authentication also supports server functions. Bind its adapter in the web runtime.
export const webRequestMiddleware = createMiddleware().server((request) => {
  const { authenticateWeb } = request.context;
  return authenticateWeb ? authenticateWeb(request) : request.next();
});
