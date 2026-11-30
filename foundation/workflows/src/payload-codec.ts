import { fileURLToPath } from "node:url";

import {
  defaultPayloadConverter,
  type DataConverter,
  type LoadedDataConverter,
  type Payload,
  type PayloadCodec,
} from "@temporalio/common";
import proto from "@temporalio/proto";

import { encryptBytes, decryptBytes, cipherName } from "./encryption.ts";
import { failureConverter } from "./failure-converter.ts";
import { activeKey, isKeyId, keyFor, legacyKeyId, type Keyring } from "./keyring.ts";

// The protobuf module is CommonJS, so Node cannot take its named exports directly.
const { temporal } = proto;

export const encryptedEncoding = "binary/encrypted";
/** Outer metadata that names which keyring entry sealed the payload. */
export const payloadKeyIdField = "encryption-key-id";
const text = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Length-prefixed encoding, cipher, and key id. The codec never sees a workflow id:
 * Temporal applies one codec to every payload, including those a codec server decrypts
 * for display, and the server chooses which task receives a stored payload.
 */
const metadataAad = (keyId: string) =>
  [encryptedEncoding, cipherName, keyId].map((part) => `${part.length}:${part}`).join("");

const outerMetadata = (keyId: string) => ({
  encoding: text.encode(encryptedEncoding),
  cipher: text.encode(cipherName),
  [payloadKeyIdField]: text.encode(keyId),
});

const assertKeyring = (ring: Keyring) => {
  if (!ring.keys.has(ring.activeId)) {
    throw new Error("Unknown encryption key.");
  }
  for (const key of ring.keys.values()) {
    if (key.byteLength !== 32) {
      throw new Error("An encryption key must be 32 bytes.");
    }
  }
};

const fieldText = (payload: Payload, field: string) =>
  textDecoder.decode(payload.metadata?.[field] ?? new Uint8Array());

const payloadKeyId = (payload: Payload) => {
  const encoded = payload.metadata?.[payloadKeyIdField];
  if (encoded === undefined) {
    return undefined;
  }
  const keyId = textDecoder.decode(encoded);
  if (!isKeyId(keyId)) {
    throw new Error("Refusing a workflow payload with an invalid key id.");
  }
  return keyId;
};

const legacyMetadata = () => ({
  encoding: text.encode(encryptedEncoding),
  cipher: text.encode(cipherName),
});

const encryptPayload = (ring: Keyring, payload: Payload): Payload => {
  const plain = temporal.api.common.v1.Payload.encode(payload).finish();
  if (ring.legacyWire) {
    return {
      metadata: legacyMetadata(),
      data: encryptBytes(activeKey(ring), plain, undefined),
    };
  }
  const keyId = ring.activeId;
  return {
    metadata: outerMetadata(keyId),
    data: encryptBytes(activeKey(ring), plain, metadataAad(keyId)),
  };
};

const decryptPayload = (ring: Keyring, payload: Payload): Payload => {
  if (fieldText(payload, "encoding") !== encryptedEncoding) {
    throw new Error("Refusing a workflow payload that is not encrypted.");
  }
  if (fieldText(payload, "cipher") !== cipherName) {
    throw new Error("Refusing a workflow payload with an unexpected cipher.");
  }
  const data = payload.data ?? new Uint8Array();
  const keyId = payloadKeyId(payload);
  // Missing key id is history from before this field existed. It is not a hint to try every key.
  const plain =
    keyId === undefined
      ? decryptBytes(keyFor(ring, legacyKeyId), data, undefined)
      : decryptBytes(keyFor(ring, keyId), data, metadataAad(keyId));
  return temporal.api.common.v1.Payload.decode(plain);
};

/**
 * Encrypt each whole payload, metadata included, with AES-256-GCM. The stored data is
 * `iv || tag || ciphertext`. The server sees the encrypted encoding, the cipher name, and
 * the key id. Payloads that are not encrypted are rejected so plaintext cannot enter or
 * leave unnoticed.
 */
export const createPayloadCodec = (ring: Keyring): PayloadCodec => {
  assertKeyring(ring);
  return {
    encode: async (payloads) => payloads.map((payload) => encryptPayload(ring, payload)),
    decode: async (payloads) => payloads.map((payload) => decryptPayload(ring, payload)),
  };
};

const failureConverterPath = fileURLToPath(new URL("./failure-converter.ts", import.meta.url));

/**
 * The data converter for a worker: default JSON conversion, failure messages and stack
 * traces moved into encoded attributes, then encryption of every payload. The failure
 * converter is a path because workflow code converts failures inside its sandbox.
 */
export const createDataConverter = (ring: Keyring): DataConverter => ({
  payloadCodecs: [createPayloadCodec(ring)],
  failureConverterPath,
});

/**
 * The same conversion for a client, with the failure converter supplied as a loaded
 * instance, so a client never has to load a module by path.
 */
export const createClientDataConverter = (ring: Keyring): DataConverter => {
  const loaded: LoadedDataConverter = {
    payloadConverter: defaultPayloadConverter,
    failureConverter,
    payloadCodecs: [createPayloadCodec(ring)],
  };
  return loaded;
};
