import { expect, it } from "vite-plus/test";

import { isLoopbackHostname } from "../src/index";

it("accepts only Merit’s configured local hostnames", () => {
  for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
    expect(isLoopbackHostname(hostname)).toBe(true);
  }
  for (const hostname of ["localhost.example", "127.0.0.2", "0.0.0.0", "[::]", ""]) {
    expect(isLoopbackHostname(hostname)).toBe(false);
  }
});
