import { createServerEntry, getResponseHeaders } from "@tanstack/react-start/server";
import { expect, it } from "vite-plus/test";

import { startDemoSession } from "./demo.server";

it.each([true, false])(
  "uses the public transport's secure cookie setting (%s)",
  async (secureCookies) => {
    const expiresAt = new Date("2027-01-01");
    const entry = createServerEntry({
      fetch: async () =>
        Response.json(
          await startDemoSession(
            { fresh: true },
            {
              secureCookies,
              demo: {
                start: async () => ({
                  state: { status: "empty" },
                  cookie: { token: "guest", expiresAt },
                }),
              },
            },
          ),
          {
            headers: getResponseHeaders()
              .getSetCookie()
              .map((cookie): [string, string] => ["set-cookie", cookie]),
          },
        ),
    });
    const response = await entry.fetch(new Request("http://upstream.internal/"));
    expect(await response.json()).toEqual({ status: "empty" });
    const attributes = response.headers.get("set-cookie")?.split("; ");
    expect(attributes).toEqual(
      expect.arrayContaining([
        "merit-demo-session=guest",
        "HttpOnly",
        "SameSite=Lax",
        "Path=/",
        "Expires=" + expiresAt.toUTCString(),
      ]),
    );
    expect(attributes?.includes("Secure")).toBe(secureCookies);
  },
);
