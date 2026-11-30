import { assert, describe, expect, it } from "vite-plus/test";

import { encryptBytes, legacyKeyId, singleKey, type Keyring } from "@merit/workflows/encryption";

import { openInvitationToken, sealInvitationToken } from "./invitation-token";

const token = "ab".repeat(32);
const id = "invitation-1";
const retired = new Uint8Array(32).fill(3);
const current = new Uint8Array(32).fill(8);
const rotated: Keyring = {
  activeId: "2",
  keys: new Map([
    ["2", current],
    [legacyKeyId, retired],
  ]),
};

const legacyEnvelope = (key: Uint8Array) =>
  encryptBytes(key, Buffer.from(token), `organization-invitation:${id}`).toString("base64");

describe("invitation dispatch envelopes", () => {
  it("seals with the active key id and opens only for that invitation", () => {
    const sealed = sealInvitationToken(rotated, id, token);
    const body = sealed.split(":").at(-1);

    expect(sealed.startsWith("v2:2:")).toBe(true);
    assert(body);
    expect(Buffer.from(body, "base64").includes(token)).toBe(false);
    expect(openInvitationToken(rotated, id, sealed)).toBe(token);
    expect(() => openInvitationToken(rotated, "invitation-2", sealed)).toThrow();
    expect(() => openInvitationToken(singleKey(retired), id, sealed)).toThrow(
      "Unknown encryption key.",
    );
  });

  it("binds the key id, so a swapped id does not open under the other key", () => {
    const sameBytes: Keyring = {
      activeId: "2",
      keys: new Map([
        ["2", current],
        [legacyKeyId, current],
      ]),
    };
    const sealed = sealInvitationToken(sameBytes, id, token);
    const swapped = sealed.replace("v2:2:", "v2:1:");

    expect(() => openInvitationToken(sameBytes, id, swapped)).toThrow();
  });

  it("keeps the previous envelope shape for a bare key", () => {
    const bare: Keyring = { ...singleKey(retired), legacyWire: true };
    const sealed = sealInvitationToken(bare, id, token);

    expect(sealed.includes(":")).toBe(false);
    expect(openInvitationToken(bare, id, sealed)).toBe(token);
    expect(openInvitationToken(rotated, id, sealed)).toBe(token);
  });

  it("opens an unprefixed envelope with key 1", () => {
    const sealed = legacyEnvelope(retired);

    expect(openInvitationToken(rotated, id, sealed)).toBe(token);
    expect(() => openInvitationToken(singleKey(current, "2"), id, sealed)).toThrow(
      "Unknown encryption key.",
    );
    expect(() => openInvitationToken(rotated, id, legacyEnvelope(current))).toThrow();
  });

  it("rejects an envelope that names no usable key", () => {
    expect(() => openInvitationToken(rotated, id, "v2:not an id:QQ==")).toThrow(
      "Invalid invitation dispatch envelope.",
    );
    expect(() => openInvitationToken(rotated, id, "v2:1:not base64!")).toThrow(
      "Invalid invitation dispatch envelope.",
    );
    expect(() => openInvitationToken(rotated, id, "v2:1")).toThrow(
      "Invalid invitation dispatch envelope.",
    );
    expect(() => openInvitationToken(rotated, id, "v2::QQ==")).toThrow(
      "Invalid invitation dispatch envelope.",
    );
    expect(() => openInvitationToken(rotated, id, "legacy:envelope")).toThrow(
      "Invalid invitation dispatch envelope.",
    );
  });
});
