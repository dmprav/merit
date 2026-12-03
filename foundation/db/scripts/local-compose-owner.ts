const forbiddenConnectionParams = new Set(["host", "hostaddr", "port", "user"]);

const hasForbiddenConnectionParam = (url: URL) =>
  Array.from(url.searchParams.keys()).some((key) =>
    forbiddenConnectionParams.has(key.toLowerCase()),
  );

export const isLocalComposeOwner = (value: string) => {
  const url = URL.parse(value);
  return Boolean(
    url &&
    (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
    !hasForbiddenConnectionParam(url) &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
    url.port === "55432" &&
    url.username === "merit",
  );
};
