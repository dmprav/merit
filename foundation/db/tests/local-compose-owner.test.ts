import { expect, it } from "vite-plus/test";

import { isLocalComposeOwner } from "../scripts/local-compose-owner";

it.each([
  "postgres://merit:merit@127.0.0.1:55432/merit",
  "postgresql://merit@127.0.0.1:55432/merit",
  "postgres://merit@localhost:55432/merit",
  "postgres://merit@127.0.0.1:55432/merit?sslmode=disable",
])("accepts %s", (url) => {
  expect(isLocalComposeOwner(url)).toBe(true);
});

it.each([
  ["a remote host", "postgres://merit@db.example.com:55432/merit"],
  ["an uppercase localhost", "postgres://merit@LOCALHOST:55432/merit"],
  ["another port", "postgres://merit@127.0.0.1:5432/merit"],
  ["no port", "postgres://merit@127.0.0.1/merit"],
  ["another user", "postgres://admin@127.0.0.1:55432/merit"],
  ["no user", "postgres://127.0.0.1:55432/merit"],
  ["another protocol", "mysql://merit@127.0.0.1:55432/merit"],
  ["an unparsable URL", "not a url"],
  ["a host param", "postgres://merit@127.0.0.1:55432/merit?host=evil.example"],
  ["an uppercase HOST param", "postgres://merit@127.0.0.1:55432/merit?HOST=evil.example"],
  ["a percent-encoded host param", "postgres://merit@127.0.0.1:55432/merit?h%6fst=evil.example"],
  ["a hostaddr param", "postgres://merit@127.0.0.1:55432/merit?hostaddr=10.0.0.1"],
  ["a port param", "postgres://merit@127.0.0.1:55432/merit?port=5432"],
  ["a user param", "postgres://merit@127.0.0.1:55432/merit?user=admin"],
])("rejects %s", (_label, url) => {
  expect(isLocalComposeOwner(url)).toBe(false);
});
