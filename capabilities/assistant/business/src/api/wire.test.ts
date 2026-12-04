import { expect, it } from "vite-plus/test";

import { assistantCommandSchema, assistantMessageSchema } from "./wire";

const id = "01h000000000";
const longestMessage = "x".repeat(16_000);

it("normalizes the longest valid message when parsing a start command", () => {
  expect(
    assistantCommandSchema.parse({ action: "start", id, message: `\n ${longestMessage} \t` }),
  ).toEqual({ action: "start", id, message: longestMessage });
});

it.each([
  ["whitespace alone", " \t\n"],
  ["more than 16,000 characters after trimming", ` ${longestMessage}x `],
])("rejects %s as a message", (_description, message) => {
  expect(assistantMessageSchema.safeParse(message).success).toBe(false);
});

it.each([
  ["2026-12-03T08:30:00.123456Z", true],
  ["0000-12-03T08:30:00.123456Z", false],
])("checks whether %s is a usable recent-chat cursor", (updatedAt, allowed) => {
  expect(
    assistantCommandSchema.safeParse({ action: "list", after: { id, updatedAt } }).success,
  ).toBe(allowed);
});
