import { expect, it } from "vite-plus/test";

import { readWebOrigin } from "../src/server/runtime-config.server";
import { startInstance } from "../src/start";

it.each([
  [
    { Origin: "https://grants.example" },
    "https://grants.example",
    "http://upstream.internal/",
    200,
  ],
  [
    { Referer: "https://grants.example/app" },
    "https://grants.example",
    "http://upstream.internal/",
    200,
  ],
  [
    { Origin: "http://upstream.internal" },
    "https://grants.example",
    "http://upstream.internal/",
    403,
  ],
  [{}, "https://grants.example", "http://upstream.internal/", 403],
  [{ Origin: "http://127.0.0.1:4000" }, undefined, "http://127.0.0.1:4000/", 200],
  [{ Origin: "http://localhost:4000" }, undefined, "http://127.0.0.1:4000/", 403],
] as const)(
  "checks fallback browser metadata against the configured public origin (%j)",
  async (headers, origin, url, status) => {
    const appOrigin = readWebOrigin(
      { APP_ORIGIN: origin },
      { development: true, localWorkspace: false },
    ).forRequest(new URL(url));
    const { requestMiddleware } = await startInstance.getOptions();
    const response = await requestMiddleware![0]!.options.server!({
      handlerType: "serverFn",
      context: { appOrigin },
      request: new Request(url, {
        headers: new Headers(headers as HeadersInit),
      }),
      next: () => new Response("accepted"),
    } as never);
    expect(response).toHaveProperty("status", status);
  },
);
