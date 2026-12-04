export const isLoopbackHostname = (hostname: string) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

export const readCookie = (cookies: string | null, name: string) => {
  const prefix = `${name}=`;
  return cookies
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
};
