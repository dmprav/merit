import { env as processEnvironment } from "node:process";

import { readAppOrigin } from "./runtime-config.server";

type Environment = Readonly<Record<string, string | undefined>>;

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

export const acceptPublicHost = (
  request: Request,
  env: Environment = processEnvironment,
): Request | Response => {
  const origin = new URL(readAppOrigin(request, env));
  const urlHost = new URL(request.url).host;
  const header = request.headers.get("host");
  const host = header === null ? urlHost : normalizedHost(header, origin.protocol);
  if (host !== origin.host || urlHost !== origin.host) {
    return misdirected();
  }
  for (const name of forwardedHostHeaders) {
    request.headers.delete(name);
  }
  return request;
};
