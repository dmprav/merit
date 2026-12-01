import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import type { ApplicationRequestContext } from "../src/request-context";

const { render } = vi.hoisted(() => ({
  render: vi.fn(
    (_request: Request, { context }: { context: ApplicationRequestContext & { nonce?: string } }) =>
      new Response(
        context.nonce ? `<script nonce="${context.nonce}"></script>` : "<script></script>",
        {
          headers: { "Content-Type": "text/html" },
        },
      ),
  ),
}));

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: render },
  createServerEntry: <T>(entry: T) => entry,
}));

afterEach(() => vi.unstubAllEnvs());

const serve = async (origin: string) => {
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("CLERK_ISSUER", "https://clerk.merit.example");
  vi.stubEnv("VITE_POSTHOG_KEY", "test-analytics");
  vi.stubEnv("VITE_POSTHOG_HOST", "https://analytics.merit.example/ingest");
  vi.resetModules();
  const { default: entry } = await import("../src/server");
  return () => entry.fetch(new Request("http://internal/app"), {} as never);
};

it("shares a fresh nonce with the renderer and policy behind HTTPS termination", async () => {
  const fetch = await serve("https://merit.example");
  const nonces = new Set<string>();
  for (const response of [await fetch(), await fetch()]) {
    const nonce = /nonce="([A-Za-z0-9+/]{22}==)"/.exec(await response.text())?.[1];
    assert.isDefined(nonce, "the renderer received a fresh document nonce");
    const policy = response.headers.get("Content-Security-Policy");
    expect(response.headers.has("Content-Security-Policy-Report-Only")).toBe(false);
    expect(policy).toContain(`'nonce-${nonce}' https://clerk.merit.example`);
    expect(policy).toContain("form-action 'self' https://clerk.merit.example");
    expect(policy).toContain("https://analytics.merit.example");
    nonces.add(nonce);
  }
  expect(nonces.size).toBe(2);
  expect(render.mock.lastCall?.[1].context.secureCookies).toBe(true);
});

it("omits HTTPS-only protections for a loopback HTTP origin", async () => {
  const fetch = await serve("http://localhost:3000");
  const response = await fetch();
  expect(await response.text()).toBe("<script></script>");
  expect(render.mock.lastCall?.[1].context.secureCookies).toBe(false);
  expect(response.headers.has("Strict-Transport-Security")).toBe(false);
  expect(response.headers.has("Content-Security-Policy-Report-Only")).toBe(false);
});
