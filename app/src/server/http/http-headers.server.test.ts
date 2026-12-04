import { expect, it } from "vite-plus/test";

import { applySecurityHeaders, createDocumentPolicy } from "./http-headers.server";

const policy = createDocumentPolicy(
  "https://clerk.merit.example",
  {
    apiKey: "test-analytics",
    host: "https://analytics.merit.example/ingest",
  },
  false,
);

const directiveSources = (policy: string, name: string) =>
  policy
    .split(/[;,]/)
    .map((directive) => directive.trim().split(/\s+/))
    .find(([directive]) => directive === name)
    ?.slice(1);

it("protects HTML while preserving stricter route headers", () => {
  const { headers } = applySecurityHeaders(
    new Response("page", {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "form-action 'self'",
        "Referrer-Policy": "no-referrer",
      },
    }),
    { publicHttps: true, documentPolicy: policy, nonce: "request-nonce" },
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
  expect(headers.has("Content-Security-Policy-Report-Only")).toBe(false);
  expect(headers.has("Reporting-Endpoints")).toBe(false);
  const enforced = headers.get("Content-Security-Policy") ?? "";
  expect(enforced).toContain("script-src 'self' 'nonce-request-nonce' https://clerk.merit.example");
  expect(enforced).toContain("https://analytics.merit.example");
  expect(enforced).toContain("default-src 'self'");
  expect(directiveSources(enforced, "frame-src")).toEqual(
    expect.arrayContaining(["https://challenges.cloudflare.com", "https://*.protect.clerk.com"]),
  );
  expect(directiveSources(enforced, "img-src")).toEqual(
    expect.arrayContaining(["data:", "https://img.clerk.com"]),
  );
  expect(directiveSources(enforced, "worker-src")).toEqual(expect.arrayContaining(["blob:"]));
  expect(enforced).toContain("form-action 'self' https://clerk.merit.example");
  expect(enforced).not.toContain("report-to");
});

it("reports enforced policy violations when a collector is configured", () => {
  const reporting = createDocumentPolicy(
    "https://clerk.merit.example",
    { apiKey: "test-analytics", host: "https://analytics.merit.example/ingest" },
    true,
  );
  const { headers } = applySecurityHeaders(
    new Response("page", { headers: { "Content-Type": "text/html" } }),
    {
      publicHttps: true,
      documentPolicy: reporting,
      nonce: "request-nonce",
      reportUri: "https://csp.merit.example/report",
    },
  );
  expect(headers.get("Content-Security-Policy")).toContain("report-to merit-csp");
  expect(headers.get("Reporting-Endpoints")).toBe('merit-csp="https://csp.merit.example/report"');
});

it.each([
  ["application/pdf", "inline; filename=proposal.pdf", "'self'"],
  ["application/pdf", "attachment", "'none'"],
  ["text/html", "inline", "'none'"],
])("sets frame ancestors for %s, %s to %s", (type, disposition, ancestors) => {
  const response = new Response(null, {
    headers: { "Content-Type": type, "Content-Disposition": disposition },
  });
  const { headers } = applySecurityHeaders(response, {
    publicHttps: true,
    documentPolicy: policy,
    nonce: "request-nonce",
  });
  const csp = headers.get("Content-Security-Policy") ?? "";
  expect(csp).toContain(`frame-ancestors ${ancestors}`);
  expect(csp.includes("script-src 'none'")).toBe(type === "application/pdf");
  if (type === "application/pdf") {
    expect(directiveSources(csp, "connect-src")).toEqual(["'none'"]);
    expect(directiveSources(csp, "form-action")).toEqual(["'none'"]);
  }
  expect(csp.includes("nonce-request-nonce")).toBe(type === "text/html");
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
});
