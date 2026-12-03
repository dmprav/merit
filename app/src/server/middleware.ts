import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createMiddleware } from "@tanstack/react-start";

// Request authentication also supports server functions. The runtime supplies the allowed origin.
export const webRequestMiddleware = createMiddleware().server((request) => {
  const { clerkOrigin } = request.context;
  if (!clerkOrigin) {
    return request.next();
  }
  const authenticate = clerkMiddleware({ authorizedParties: [clerkOrigin] }).options.server;
  if (!authenticate) {
    throw new Error("Clerk middleware did not provide a server handler.");
  }
  return authenticate(request);
});
