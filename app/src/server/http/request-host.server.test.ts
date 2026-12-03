import { expect, it } from "vite-plus/test";

import { readWebOrigin } from "../runtime-config.server";
import { validateAndSanitizeRequestHost } from "./request-host.server";

const canonical = "https://merit.example";

const accept = (url: string, headers?: HeadersInit, origin = canonical) =>
  validateAndSanitizeRequestHost(new Request(url, headers ? { headers } : undefined), origin);

it("accepts the configured host, including its default port and letter case", () => {
  for (const headers of [undefined, { host: "merit.example:443" }, { host: "Merit.Example" }]) {
    const request = new Request("https://merit.example/app", headers ? { headers } : undefined);
    expect(validateAndSanitizeRequestHost(request, canonical)).toBe(request);
  }
});

it.each([
  ["https://attacker.example/app", undefined],
  ["https://merit.example/app", { host: "attacker.example" }],
  ["https://merit.example/app", { host: "merit.example:444" }],
  ["https://merit.example/app", { host: "merit.example, attacker.example" }],
  ["https://merit.example/app", { host: "merit.example/admin" }],
  ["http://127.0.0.1:3000/app", undefined],
])("refuses a request that does not name the public host (%j)", (url, headers) => {
  const response = accept(url, headers);
  expect(response).toBeInstanceOf(Response);
  if (!(response instanceof Response)) {
    return;
  }
  expect(response.status).toBe(421);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.body).toBeNull();
});

it("drops forwarded host and scheme headers after the public host matches", () => {
  const request = new Request("https://merit.example/app", {
    headers: {
      "x-forwarded-host": "attacker.example",
      "x-forwarded-proto": "http",
      forwarded: "host=attacker.example;proto=http",
      "cloudfront-forwarded-proto": "http",
    },
  });

  expect(validateAndSanitizeRequestHost(request, canonical)).toBe(request);
  expect(request.headers.get("x-forwarded-host")).toBeNull();
  expect(request.headers.get("x-forwarded-proto")).toBeNull();
  expect(request.headers.get("forwarded")).toBeNull();
  expect(request.headers.get("cloudfront-forwarded-proto")).toBeNull();
});

it("accepts the preview port on a portless loopback origin and refuses another name", () => {
  const preview = "http://127.0.0.1";

  expect(accept("http://127.0.0.1:54321/app", { host: "127.0.0.1:54321" }, preview)).toBeInstanceOf(
    Request,
  );
  const response = accept("http://127.0.0.1:54321/app", { host: "attacker.example" }, preview);
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});

it("keeps an explicit loopback port exact", () => {
  const preview = "http://127.0.0.1:3000";

  expect(accept("http://127.0.0.1:3000/app", undefined, preview)).toBeInstanceOf(Request);
  const response = accept("http://127.0.0.1:4000/app", undefined, preview);
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});

it("lets a local loopback request use its own host and refuses any other", () => {
  const origin = readWebOrigin({}, { development: true, localWorkspace: false });
  const loopback = "http://127.0.0.1:4000/app";
  const publicUrl = "http://attacker.example/app";

  expect(accept(loopback, undefined, origin.forRequest(new URL(loopback)))).toBeInstanceOf(Request);
  const response = accept(publicUrl, undefined, origin.forRequest(new URL(publicUrl)));
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});
