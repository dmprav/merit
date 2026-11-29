import { expect, it } from "vite-plus/test";

import { readCookie } from "../src/cookies";

it("reads the first exact cookie name and preserves its raw value", () => {
  const cookies = "visitorId=wrong; visitor=a=b%20c; visitor=later; empty=";
  expect(readCookie(cookies, "visitor")).toBe("a=b%20c");
  expect(readCookie(cookies, "empty")).toBe("");
  expect(readCookie(cookies, "visit")).toBeUndefined();
  expect(readCookie(null, "visitor")).toBeUndefined();
});
