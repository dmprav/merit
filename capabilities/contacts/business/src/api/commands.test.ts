import { describe, expect, it } from "vite-plus/test";

import { contactCommandSchema } from "./commands";

const address = {
  workspaceSlug: "alder",
  contactId: "60000000-0000-4000-8000-000000000001",
};
const details = { name: "", email: "office@example.test", affiliation: "" };

describe("contact commands", () => {
  it("accepts email-only contacts for creation and updates", () => {
    const raw = { ...details, email: "  Office@Example.test  " };

    for (const action of ["create", "update"]) {
      expect(contactCommandSchema.parse({ ...address, action, details: raw })).toEqual({
        ...address,
        action,
        details,
      });
    }
  });

  it("accepts a name without an email and trims the shared profile's text", () => {
    const command = {
      ...address,
      action: "create",
      details: { name: "  Sam Reed  ", email: "", affiliation: "  Alder Foundation  " },
    };

    expect(contactCommandSchema.parse(command)).toEqual({
      ...command,
      details: { name: "Sam Reed", email: "", affiliation: "Alder Foundation" },
    });
  });

  it.each(["name", "affiliation"] as const)(
    "limits %s to 200 characters after trimming",
    (field) => {
      const command = {
        ...address,
        action: "create",
        details: { ...details, [field]: ` ${"a".repeat(200)} ` },
      };

      expect(contactCommandSchema.parse(command)).toEqual({
        ...command,
        details: { ...details, [field]: "a".repeat(200) },
      });
      expect(
        contactCommandSchema.safeParse({
          ...command,
          details: { ...details, [field]: "a".repeat(201) },
        }).success,
      ).toBe(false);
    },
  );

  it.each([
    { rule: "a name or email", details: { name: "  ", email: "", affiliation: "A foundation" } },
    {
      rule: "a well-formed email",
      details: { name: "Sam", email: "not-an-email", affiliation: "" },
    },
  ])("requires $rule", ({ details }) => {
    expect(contactCommandSchema.safeParse({ ...address, action: "create", details }).success).toBe(
      false,
    );
  });

  it.each(["archive", "restore"])("requires an integer revision for %s", (action) => {
    const command = { ...address, action };

    for (const expectedContactRevision of [undefined, null, -1, 0.5, "0"]) {
      expect(contactCommandSchema.safeParse({ ...command, expectedContactRevision }).success).toBe(
        false,
      );
    }
    for (const expectedContactRevision of [0, 7]) {
      expect(contactCommandSchema.parse({ ...command, expectedContactRevision })).toEqual({
        ...command,
        expectedContactRevision,
      });
    }
  });

  it("omits expectedContactRevision on Tier 1 profile updates and rejects unexpected revision keys", () => {
    expect(contactCommandSchema.parse({ ...address, action: "update", details })).toEqual({
      ...address,
      action: "update",
      details,
    });
    expect(
      contactCommandSchema.safeParse({
        ...address,
        action: "update",
        details,
        expectedContactRevision: 0,
      }).success,
    ).toBe(false);
  });

  it("keeps lifecycle and ownership changes out of profile updates", () => {
    const command = { ...address, action: "update", details };

    expect(contactCommandSchema.safeParse({ ...command, archived: true }).success).toBe(false);
    expect(
      contactCommandSchema.safeParse({
        ...command,
        details: { ...details, organizationId: "birch" },
      }).success,
    ).toBe(false);
  });

  it.each(["archive", "restore"])("keeps profile changes out of %s commands", (action) => {
    const command = { ...address, action, expectedContactRevision: 0 };

    expect(contactCommandSchema.safeParse({ ...command, details }).success).toBe(false);
    expect(contactCommandSchema.safeParse({ ...command, archived: true }).success).toBe(false);
  });

  it("rejects caller-supplied ownership on creation", () => {
    expect(
      contactCommandSchema.safeParse({
        ...address,
        action: "create",
        details,
        organizationId: "birch",
      }).success,
    ).toBe(false);
  });
});
