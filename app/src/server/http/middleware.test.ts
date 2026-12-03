import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import type { ApplicationRequestContext } from "../../request-context";
import { createWebAuthentication, webRequestMiddleware } from "./middleware";

const { authenticate, clerkMiddleware } = vi.hoisted(() => {
  const authenticate = vi.fn(() => new Response());
  const clerkMiddleware = vi.fn(() => ({ options: { server: authenticate } }));
  return { authenticate, clerkMiddleware };
});
vi.mock("@clerk/tanstack-react-start/server", () => ({ clerkMiddleware }));

afterEach(() => vi.clearAllMocks());

const server = (authenticateWeb?: ReturnType<typeof createWebAuthentication>) => {
  const middleware = webRequestMiddleware.options.server;
  assert(middleware);
  const next = vi.fn();
  const request = {
    request: new Request("https://merit.example"),
    pathname: "/",
    handlerType: "router",
    context: { ...({} as ApplicationRequestContext), authenticateWeb },
    next,
  } as Parameters<typeof middleware>[0];
  return { result: middleware(request), next, request };
};

it("serves requests without browser authentication when the runtime omits it", async () => {
  const { result, next } = server();
  await result;
  expect(next).toHaveBeenCalledOnce();
  expect(clerkMiddleware).not.toHaveBeenCalled();
});

it("configures Clerk once and authenticates each request using the runtime settings", async () => {
  const authenticateWeb = createWebAuthentication("https://merit.example", {
    browserPublishableKey: "pk_test_example",
    secretKey: "sk_test_example",
  });
  const first = server(authenticateWeb);
  const second = server(authenticateWeb);
  await Promise.all([first.result, second.result]);
  expect(clerkMiddleware).toHaveBeenCalledExactlyOnceWith({
    authorizedParties: ["https://merit.example"],
    publishableKey: "pk_test_example",
    secretKey: "sk_test_example",
  });
  expect(authenticate.mock.calls).toEqual([[first.request], [second.request]]);
  expect(first.next).not.toHaveBeenCalled();
  expect(second.next).not.toHaveBeenCalled();
});
