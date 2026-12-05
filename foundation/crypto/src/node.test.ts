import { expect, it } from "vite-plus/test";

import { sha256Hex } from "./index";
import { sha256HexSync } from "./node.server";

it("hashes UTF-8 text with the same SHA-256 digest in both runtimes", async () => {
  const value = "Iñtërnâtiônàlizætiøn ☕";
  const expected = "a58f17925e38ef3305b9eb0566284d1eebfb2fb57e9d31a06615d910da199edc";
  expect(sha256HexSync(value)).toBe(expected);
  expect(await sha256Hex(value)).toBe(expected);
});

it("hashes only the bytes in the supplied view", () => {
  const bytes = Uint8Array.of(42, 0, 255, 42).subarray(1, 3);
  expect(sha256HexSync(bytes)).toBe(
    "06eb7d6a69ee19e5fbdf749018d3d2abfa04bcbd1365db312eb86dc7169389b8",
  );
});
