import { defaultPostHogHost } from "@merit/analytics/server";

const baseline = (ancestors: "'none'" | "'self'") =>
  `frame-ancestors ${ancestors}; object-src 'none'; base-uri 'none'`;

// A PDF response is not the app document. Give it no script, connection, or form capability.
const pdfPolicy = (ancestors: "'none'" | "'self'") =>
  `default-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; ${baseline(ancestors)}`;

const httpsSource = (value: string) => {
  const url = URL.parse(value);
  return url?.protocol === "https:" ? url.origin : undefined;
};

export const createDocumentPolicy = (
  issuer: string,
  analytics: { apiKey?: string; host?: string },
  report: boolean,
) => {
  const clerk = httpsSource(issuer);
  const postHog = analytics.apiKey?.trim()
    ? httpsSource(analytics.host?.trim() || defaultPostHogHost)
    : undefined;
  const challenge = "https://challenges.cloudflare.com";
  const protect = "https://*.protect.clerk.com";
  const scriptSources = clerk ? ` ${clerk} ${challenge} ${protect}` : "";
  const connectSources = ["'self'", clerk, clerk && `${protect}:*`, postHog]
    .filter(Boolean)
    .join(" ");
  const formAction = clerk ? `'self' ${clerk}` : "'self'";
  return (nonce: string) => {
    const directives = [
      baseline("'none'"),
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'${scriptSources}`,
      `connect-src ${connectSources}`,
      clerk ? `frame-src 'self' ${challenge} ${protect}` : "frame-src 'self'",
      clerk ? "img-src 'self' data: https://img.clerk.com" : "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "worker-src 'self' blob:",
      `form-action ${formAction}`,
    ];
    if (report) {
      directives.push("report-to merit-csp");
    }
    return directives.join("; ");
  };
};

const contentSecurityPolicy = (
  contentType: string | undefined,
  inlinePdf: boolean,
  nonce: string | undefined,
  documentPolicy: (nonce: string) => string,
) => {
  if (contentType === "application/pdf") {
    return pdfPolicy(inlinePdf ? "'self'" : "'none'");
  }
  if (nonce && contentType === "text/html") {
    return documentPolicy(nonce);
  }
  return baseline("'none'");
};

type SecurityHeaderPolicy = {
  publicHttps: boolean;
  documentPolicy: (nonce: string) => string;
  nonce?: string;
  reportUri?: string;
};

export const applySecurityHeaders = (
  response: Response,
  { publicHttps, documentPolicy, nonce, reportUri }: SecurityHeaderPolicy,
) => {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  if (!headers.has("Permissions-Policy")) {
    headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  const contentType = headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  const inlinePdf =
    contentType === "application/pdf" &&
    headers.get("Content-Disposition")?.split(";")[0]?.trim().toLowerCase() === "inline";
  if (publicHttps) {
    headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  headers.append(
    "Content-Security-Policy",
    contentSecurityPolicy(contentType, inlinePdf, nonce, documentPolicy),
  );
  if (nonce && contentType === "text/html") {
    headers.set("Cache-Control", "private, no-store");
    if (reportUri) {
      headers.set("Reporting-Endpoints", `merit-csp="${reportUri}"`);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
