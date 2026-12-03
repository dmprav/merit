import { isLoopbackHostname } from "@merit/http";

// Clerk's handshake redirect is built from Host and X-Forwarded-* directly.
// Those headers bypass the proxy trust list, so only the configured origin may
// remain on the request that reaches it.
const forwardedHostHeaders = [
  "x-forwarded-host",
  "forwarded",
  "x-forwarded-proto",
  "cloudfront-forwarded-proto",
] as const;

const misdirected = () =>
  new Response(null, { status: 421, headers: { "Cache-Control": "no-store" } });

const forbiddenHostCharacter = (value: string) => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 32 || ",/@\\?#%".includes(character)) {
      return true;
    }
  }
  return false;
};

// Fetch omits Host and stores it in the URL. A parsed host drops a default port
// and lowercases the name, so `merit.example:443` and `Merit.Example` agree.
const normalizedHost = (value: string, protocol: string) => {
  if (value.length === 0 || value.length > 262 || forbiddenHostCharacter(value)) {
    return undefined;
  }
  const parsed = URL.parse(`${protocol}//${value}`);
  if (
    !parsed ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return undefined;
  }
  return parsed.host;
};

const hostname = (host: string, protocol: string) => URL.parse(`${protocol}//${host}`)?.hostname;

// Local preview sets a portless loopback origin and then listens on a chosen port.
const matchesPublicHost = (origin: URL, host: string | undefined, requestUrl: URL) => {
  if (host === undefined) {
    return false;
  }
  const portlessLoopback =
    origin.protocol === "http:" && origin.port === "" && isLoopbackHostname(origin.hostname);
  if (!portlessLoopback) {
    return host === origin.host && requestUrl.host === origin.host;
  }
  return (
    requestUrl.protocol === "http:" &&
    hostname(host, origin.protocol) === origin.hostname &&
    hostname(requestUrl.host, origin.protocol) === origin.hostname
  );
};

export const validateAndSanitizeRequestHost = (
  request: Request,
  origin: string,
): Request | Response => {
  const publicUrl = new URL(origin);
  const requestUrl = new URL(request.url);
  const header = request.headers.get("host");
  const host = header === null ? requestUrl.host : normalizedHost(header, publicUrl.protocol);
  if (!matchesPublicHost(publicUrl, host, requestUrl)) {
    return misdirected();
  }
  // Keep the original request's transport metadata, including its socket peer.
  for (const name of forwardedHostHeaders) {
    request.headers.delete(name);
  }
  return request;
};
