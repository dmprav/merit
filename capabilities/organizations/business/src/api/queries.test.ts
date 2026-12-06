import { describe, expect, it } from "vite-plus/test";

import { accessRequestPageInput, administratorInvitationState, teamEventInput } from "./queries";

describe("access request pagination", () => {
  const id = "10000000-0000-4000-8000-000000000001";

  it("defaults to twenty requests", () => {
    expect(accessRequestPageInput.parse({}).limit).toBe(20);
  });

  it("requires the review status as well as the ID to resume a page", () => {
    const after = { id, reviewed: false };
    expect(accessRequestPageInput.parse({ after }).after).toEqual(after);
    expect(accessRequestPageInput.safeParse({ after: { id } }).success).toBe(false);
  });
});

describe("team event content", () => {
  const request = { workspaceSlug: "alder", eventId: "10000000-0000-4000-8000-000000000001" };

  it("defaults to the first 8,000 characters", () => {
    expect(teamEventInput.parse(request)).toMatchObject({ offset: 0, length: 8000 });
  });

  it.each([{ offset: -1 }, { offset: 2147483647 }, { length: 0 }, { length: 8001 }])(
    "rejects an out-of-range event slice %j",
    (range) => {
      expect(teamEventInput.safeParse({ ...request, ...range }).success).toBe(false);
    },
  );
});

describe("initial administrator status", () => {
  const now = new Date("2026-11-09T12:00:00Z");
  const pending = {
    acceptedAt: null,
    revokedAt: null,
    expiresAt: new Date("2026-11-10T12:00:00Z"),
  };
  it("reports an existing owner as joined even without an active invitation", () => {
    expect(administratorInvitationState(null, new Date("2026-11-09T12:00:00Z"), true)).toBe(
      "joined",
    );
  });

  it("distinguishes absence, revocation, pending, expiry and completed onboarding", () => {
    expect(administratorInvitationState(null, now, false)).toBe("needsAdmin");
    expect(administratorInvitationState({ ...pending, revokedAt: now }, now, false)).toBe(
      "needsAdmin",
    );
    expect(administratorInvitationState(pending, now, false)).toBe("pending");
    expect(administratorInvitationState({ ...pending, expiresAt: now }, now, false)).toBe(
      "expired",
    );
    expect(
      administratorInvitationState({ ...pending, expiresAt: now, acceptedAt: now }, now, false),
    ).toBe("joined");
  });
});
