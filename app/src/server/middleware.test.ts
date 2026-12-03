import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import type { ApplicationRequestContext } from "../request-context";
import { webRequestMiddleware } from "./middleware";

const { authenticate, clerkMiddleware } = vi.hoisted(() => {
  const authenticate = vi.fn();
  const clerkMiddleware = vi.fn(() => ({ options: { server: authenticate } }));
  return { authenticate, clerkMiddleware };
});
vi.mock("@clerk/tanstack-react-start/server", () => ({ clerkMiddleware }));

afterEach(() => vi.clearAllMocks());

const server = (clerkOrigin?: string) => {
  const middleware = webRequestMiddleware.options.server;
  assert(middleware);
  const next = vi.fn();
  const request = {
    request: new Request("https://merit.example"),
    pathname: "/",
    handlerType: "router",
    context: { ...({} as ApplicationRequestContext), clerkOrigin },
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

it("uses the supplied origin and passes the request through Clerk", async () => {
  const { result, request, next } = server("https://merit.example");
  await result;
  expect(clerkMiddleware).toHaveBeenCalledExactlyOnceWith({
    authorizedParties: ["https://merit.example"],
  });
  expect(authenticate).toHaveBeenCalledExactlyOnceWith(request);
  expect(next).not.toHaveBeenCalled();
});
