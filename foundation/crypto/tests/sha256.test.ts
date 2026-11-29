import { expect, it } from "vite-plus/test";

import { sha256Hex } from "../src/index";

it("returns the full lowercase SHA-256 hex digest of UTF-8 text", async () => {
  expect(await sha256Hex("Zoë 🌱")).toBe(
    "a2ee4085693846d972eae6bbb3db8b8b7bc2d4f25006bac1f39d818efa6be325",
  );
});
