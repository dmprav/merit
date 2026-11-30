import { z } from "zod";

/**
 * A bare base64 32-byte key is id `1`. A comma-separated list of `id:base64`
 * entries writes with the first id and decrypts each id only with its own key.
 * Ids are ASCII letters, digits, `.`, `_`, and `-`.
 */
export const legacyKeyId = "1";
const keyBytes = 32;
const maxEntries = 8;
const maxSettingLength = 4096;
const keyIdPattern = /^[A-Za-z0-9._-]{1,64}$/u;

export type Keyring = {
  /** Id written into new ciphertexts. Decrypt selects the key by the stored id. */
  activeId: string;
  /** Decrypt keys, including the one named by `activeId`. */
  keys: ReadonlyMap<string, Uint8Array>;
  /**
   * Set for a bare key. Writes then keep the ciphertext shape from before key ids, so a
   * process still running the previous release can read them during an overlapping deploy.
   */
  legacyWire?: boolean;
};

export const isKeyId = (id: string) => keyIdPattern.test(id);

const invalid = (name: string): never => {
  throw new Error(`Invalid ${name}.`);
};

export const singleKey = (key: Uint8Array, id = legacyKeyId): Keyring => {
  if (key.byteLength !== keyBytes) {
    throw new Error("An encryption key must be 32 bytes.");
  }
  if (!isKeyId(id)) {
    throw new Error("Invalid encryption key id.");
  }
  return { activeId: id, keys: new Map([[id, key]]) };
};

export const keyFor = (ring: Keyring, id: string): Uint8Array => {
  const key = ring.keys.get(id);
  if (key === undefined) {
    throw new Error("Unknown encryption key.");
  }
  return key;
};

export const activeKey = (ring: Keyring): Uint8Array => keyFor(ring, ring.activeId);

const decodeKey = (encoded: string, name: string): Uint8Array => {
  if (!z.base64().safeParse(encoded).success) {
    return invalid(name);
  }
  const key = new Uint8Array(Buffer.from(encoded, "base64"));
  if (key.byteLength !== keyBytes) {
    throw new Error(`${name} must be 32 bytes, base64 encoded.`);
  }
  return key;
};

const parseEntry = (entry: string, name: string): readonly [string, Uint8Array] => {
  const colon = entry.indexOf(":");
  if (colon <= 0) {
    return invalid(name);
  }
  const id = entry.slice(0, colon);
  if (!isKeyId(id)) {
    return invalid(name);
  }
  return [id, decodeKey(entry.slice(colon + 1), name)];
};

const ringFrom = (encoded: string, name: string): Keyring => {
  const parts = encoded.split(",");
  if (parts.length > maxEntries) {
    return invalid(name);
  }
  if (parts.some((part) => part.length === 0)) {
    return invalid(name);
  }
  const keys = new Map<string, Uint8Array>();
  let activeId = "";
  for (const entry of parts) {
    const [id, key] = parseEntry(entry, name);
    if (keys.has(id)) {
      return invalid(name);
    }
    // The first id is the write key. Empty parts already failed, so the loop sets this.
    if (activeId === "") {
      activeId = id;
    }
    keys.set(id, key);
  }
  return { activeId, keys };
};

/** Read one named keyring. `local` supplies `localKey` when the setting is blank. */
export const readKeyring = (
  setting: string | undefined,
  { local, name, localKey }: { local: boolean; name: string; localKey: string },
): Keyring => {
  const provided = setting !== undefined && setting.trim() !== "" ? setting : undefined;
  const encoded = provided ?? (local ? localKey : undefined);
  if (encoded === undefined) {
    throw new Error(`${name} is required.`);
  }
  if (encoded.length > maxSettingLength) {
    return invalid(name);
  }
  if (!encoded.includes(":") && !encoded.includes(",")) {
    return { ...singleKey(decodeKey(encoded, name)), legacyWire: true };
  }
  return ringFrom(encoded, name);
};
