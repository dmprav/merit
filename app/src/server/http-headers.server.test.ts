import { expect, it } from "vite-plus/test";

import { applySecurityHeaders, createDocumentPolicy } from "./http-headers.server";

const policy = createDocumentPolicy("https://clerk.merit.example", {
  apiKey: "test-analytics",
  host: "https://analytics.merit.example/ingest",
});

it("protects HTML while preserving stricter route headers", () => {
  const { headers } = applySecurityHeaders(
    new Response("page", {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "form-action 'self'",
        "Referrer-Policy": "no-referrer",
      },
    }),
    "request-nonce",
    policy,
  );
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
  expect(headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(headers.get("Permissions-Policy")).toContain("camera=()");
  for (const directive of [
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ]) {
    expect(headers.get("Content-Security-Policy")).toContain(directive);
  }
  expect(headers.get("Cache-Control")).toContain("no-store");
  const candidate = headers.get("Content-Security-Policy-Report-Only");
  expect(candidate).toContain(
    "script-src 'self' 'nonce-request-nonce' https://clerk.merit.example",
  );
  expect(candidate).toContain("https://analytics.merit.example");
  expect(candidate).toContain("default-src 'self'");
});

it.each([
  ["application/pdf", "inline; filename=proposal.pdf", "'self'"],
  ["application/pdf", "attachment", "'none'"],
  ["text/html", "inline", "'none'"],
])("sets frame ancestors for %s, %s to %s", (type, disposition, ancestors) => {
  const response = new Response(null, {
    headers: { "Content-Type": type, "Content-Disposition": disposition },
  });
  const { headers } = applySecurityHeaders(response, undefined, policy);
  expect(headers.get("Content-Security-Policy")).toContain(`frame-ancestors ${ancestors}`);
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
});
