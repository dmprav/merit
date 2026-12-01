import { afterEach, expect, it, vi } from "vite-plus/test";

import { acceptPublicHost } from "./request-host.server";

afterEach(() => vi.unstubAllEnvs());

const accept = (url: string, headers?: HeadersInit) =>
  acceptPublicHost(new Request(url, headers ? { headers } : undefined));

it("accepts the configured host, including its default port and letter case", () => {
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
  for (const headers of [undefined, { host: "merit.example:443" }, { host: "Merit.Example" }]) {
    const request = new Request("https://merit.example/app", headers ? { headers } : undefined);
    expect(acceptPublicHost(request)).toBe(request);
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
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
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
  vi.stubEnv("APP_ORIGIN", "https://merit.example");
  const request = new Request("https://merit.example/app", {
    headers: {
      "x-forwarded-host": "attacker.example",
      "x-forwarded-proto": "http",
      forwarded: "host=attacker.example;proto=http",
      "cloudfront-forwarded-proto": "http",
    },
  });

  expect(acceptPublicHost(request)).toBe(request);
  expect(request.headers.get("x-forwarded-host")).toBeNull();
  expect(request.headers.get("x-forwarded-proto")).toBeNull();
  expect(request.headers.get("forwarded")).toBeNull();
  expect(request.headers.get("cloudfront-forwarded-proto")).toBeNull();
});

it("accepts the preview port on a portless loopback origin and refuses another name", () => {
  vi.stubEnv("MERIT_LOCAL_PREVIEW", "1");
  vi.stubEnv("APP_ORIGIN", "http://127.0.0.1");

  expect(accept("http://127.0.0.1:54321/app", { host: "127.0.0.1:54321" })).toBeInstanceOf(Request);
  const response = accept("http://127.0.0.1:54321/app", { host: "attacker.example" });
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});

it("keeps an explicit loopback port exact", () => {
  vi.stubEnv("MERIT_LOCAL_PREVIEW", "1");
  vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:3000");

  expect(accept("http://127.0.0.1:3000/app")).toBeInstanceOf(Request);
  const response = accept("http://127.0.0.1:4000/app");
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});

it("lets a local loopback request use its own host and refuses any other", () => {
  vi.stubEnv("MERIT_LOCAL_WORKER", "1");
  vi.stubEnv("APP_ORIGIN", undefined);

  expect(accept("http://127.0.0.1:4000/app")).toBeInstanceOf(Request);
  const response = accept("http://attacker.example/app");
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) {
    expect(response.status).toBe(421);
  }
});
