export const isLoopbackHostname = (hostname: string) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
