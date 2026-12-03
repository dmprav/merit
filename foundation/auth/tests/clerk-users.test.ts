import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createClerkProfileReader } from "@merit/auth/clerk-users";

const fetch = vi.fn<typeof globalThis.fetch>();

const profile = {
  id: "account",
  banned: false,
  locked: false,
  first_name: "Dana",
  last_name: "Reed",
  username: "dana",
  email_addresses: [
    { email_address: "Dana@Example.test", verification: { status: "verified" } },
    { email_address: "unverified@example.test", verification: { status: "unverified" } },
    { email_address: "unknown@example.test", verification: null },
  ],
};

beforeEach(() => {
  fetch.mockReset();
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe("Clerk account profiles", () => {
  it("shares one provider snapshot across concurrent email and name projections in a request", async () => {
    fetch.mockResolvedValueOnce(Response.json(profile));
    const read = createClerkProfileReader("test-secret", "account");
    expect(fetch).not.toHaveBeenCalled();
    const [emails, name] = await Promise.all([
      read().then((user) => user.verifiedEmails),
      read().then((user) => user.displayName),
    ]);

    expect(emails).toEqual(["dana@example.test"]);
    expect(name).toBe("Dana Reed");
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.clerk.com/v1/users/account");
    expect(init).toMatchObject({
      headers: { Authorization: "Bearer test-secret", "Clerk-API-Version": "2026-05-12" },
      redirect: "error",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps the first snapshot and sees updated values on a fresh request", async () => {
    fetch
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ ...profile, first_name: "Updated" }));
    const firstRequest = createClerkProfileReader("test-secret", "account");
    const secondRequest = createClerkProfileReader("test-secret", "account");

    expect((await firstRequest()).displayName).toBe("Dana Reed");
    expect((await secondRequest()).displayName).toBe("Updated Reed");
    expect((await firstRequest()).displayName).toBe("Dana Reed");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["banned", "locked"])(
    "does not return verified emails for a %s account",
    async (flag) => {
      fetch.mockResolvedValueOnce(Response.json({ ...profile, [flag]: true }));
      expect((await createClerkProfileReader("test-secret", "account")()).verifiedEmails).toEqual(
        [],
      );
    },
  );

  it.each([
    { first_name: "Dana", last_name: null, username: "dana", expected: "Dana" },
    { first_name: null, last_name: "Reed", username: "dana", expected: "Reed" },
    { first_name: null, last_name: null, username: "dana", expected: "dana" },
    { first_name: null, last_name: null, username: null, expected: null },
  ])("uses the available display name: $expected", async ({ expected, ...names }) => {
    fetch.mockResolvedValueOnce(Response.json({ ...profile, ...names }));
    expect((await createClerkProfileReader("test-secret", "account")()).displayName).toBe(expected);
  });

  it("shares provider failure within a request and allows a new request to retry", async () => {
    fetch
      .mockResolvedValueOnce(new Response("Provider unavailable", { status: 503 }))
      .mockResolvedValueOnce(Response.json(profile));
    const read = createClerkProfileReader("test-secret", "account");
    await expect(read()).rejects.toMatchObject({ reason: "unavailable" });
    await expect(read()).rejects.toMatchObject({ reason: "unavailable" });
    expect(fetch).toHaveBeenCalledOnce();
    expect((await createClerkProfileReader("test-secret", "account")()).verifiedEmails).toEqual([
      "dana@example.test",
    ]);
  });

  it.each([{ banned: undefined }, { locked: undefined }, { id: "different-account" }])(
    "rejects a response without trusted account status or subject: %j",
    async (fields) => {
      fetch.mockResolvedValueOnce(Response.json({ ...profile, ...fields }));

      await expect(createClerkProfileReader("test-secret", "account")()).rejects.toMatchObject({
        reason: "unavailable",
      });
    },
  );

  it("aborts a profile response whose body stalls and reports unavailable", async () => {
    const deadline = new AbortController();
    const pull = vi.fn();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    fetch.mockImplementationOnce(async (_input, init) => {
      const signal = init?.signal;
      return new Response(
        new ReadableStream(
          {
            start(controller) {
              signal?.addEventListener("abort", () => controller.error(signal.reason), {
                once: true,
              });
            },
            pull,
          },
          { highWaterMark: 0 },
        ),
      );
    });
    const read = createClerkProfileReader("test-secret", "account");
    const reading = read();
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(deadline.signal);
    await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());

    deadline.abort(new DOMException("Profile deadline", "TimeoutError"));

    await expect(reading).rejects.toMatchObject({ reason: "unavailable" });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(5000);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
