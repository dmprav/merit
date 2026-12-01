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

it("rejects a file attachment outside the EmbeddedFiles name tree", async () => {
  const bytes = await readFile(new URL("./fixtures/file-attachment.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/EF");
  expect(text).not.toContain("/EmbeddedFiles");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});

it("allows a font resource named /JS", async () => {
  const bytes = await readFile(new URL("./fixtures/font-resource.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/Font << /JS 5 0 R >>");
  expect(text).toContain("/JS 12 Tf");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("valid");
});

it("rejects a 3D instantiation script", async () => {
  const bytes = await readFile(new URL("./fixtures/on-instantiate.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/OnInstantiate");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/JS");
  expect(text).not.toContain("/AA");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});
