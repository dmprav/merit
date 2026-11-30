import { readFile } from "node:fs/promises";

import { expect, it } from "vite-plus/test";

import { inspectSubmittedPdf } from "./validate.server";

it.each([
  ["two-pages.pdf", "valid"],
  ["link.pdf", "valid"],
  ["encrypted.pdf", "invalid"],
  ["no-pages.pdf", "invalid"],
  ["empty-crop.pdf", "invalid"],
  ["zero-width-second-page.pdf", "invalid"],
  ["javascript.pdf", "invalid"],
])("classifies %s as %s", async (name, expected) => {
  const bytes = await readFile(new URL("./fixtures/" + name, import.meta.url));
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe(expected);
});

it("rejects JavaScript hidden inside an object stream", async () => {
  const bytes = await readFile(new URL("./fixtures/javascript-object-stream.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});
