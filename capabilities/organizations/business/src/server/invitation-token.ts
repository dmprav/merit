import { z } from "zod";

import {
  activeKey,
  decryptBytes,
  encryptBytes,
  isKeyId,
  keyFor,
  legacyKeyId,
  type Keyring,
} from "@merit/workflows/encryption";

const base64 = z.base64();

const purpose = (id: string, keyId: string | undefined) =>
  keyId === undefined ? `organization-invitation:${id}` : `organization-invitation:${id}:${keyId}`;

const versionedEnvelope = (ciphertext: string) => {
  if (!ciphertext.startsWith("v2:")) {
    return undefined;
  }
  const rest = ciphertext.slice("v2:".length);
  const colon = rest.indexOf(":");
  const keyId = rest.slice(0, colon);
  const encoded = rest.slice(colon + 1);
  if (colon <= 0 || !isKeyId(keyId) || !base64.safeParse(encoded).success) {
    throw new Error("Invalid invitation dispatch envelope.");
  }
  return { keyId, encoded };
};

/**
 * Seal the token until Temporal accepts the handoff. A bare key keeps the previous
 * unprefixed envelope. A key list writes `v2:<keyId>:<base64>`.
 */
export const sealInvitationToken = (ring: Keyring, id: string, token: string) => {
  const key = activeKey(ring);
  if (ring.legacyWire) {
    return encryptBytes(key, Buffer.from(token), purpose(id, undefined)).toString("base64");
  }
  const keyId = ring.activeId;
  const sealed = encryptBytes(key, Buffer.from(token), purpose(id, keyId));
  return `v2:${keyId}:${sealed.toString("base64")}`;
};

/**
 * Open a handoff envelope. `v2:<keyId>:<base64>` uses that id and binds it into the
 * associated data. An unprefixed envelope is the previous format and uses key id `1`.
 */
export const openInvitationToken = (ring: Keyring, id: string, ciphertext: string) => {
  const versioned = versionedEnvelope(ciphertext);
  if (versioned) {
    return decryptBytes(
      keyFor(ring, versioned.keyId),
      Buffer.from(versioned.encoded, "base64"),
      purpose(id, versioned.keyId),
    ).toString();
  }
  if (ciphertext.includes(":")) {
    throw new Error("Invalid invitation dispatch envelope.");
  }
  return decryptBytes(
    keyFor(ring, legacyKeyId),
    Buffer.from(ciphertext, "base64"),
    purpose(id, undefined),
  ).toString();
};
