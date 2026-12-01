import { createCipheriv, randomBytes } from "node:crypto";

import { defaultPayloadConverter, type Payload } from "@temporalio/common";
import proto from "@temporalio/proto";
import { assert, describe, expect, it } from "vite-plus/test";

import { cipherName, decryptBytes, encryptBytes } from "./encryption.ts";
import { failureConverter } from "./failure-converter.ts";
import { singleKey, type Keyring } from "./keyring.ts";
import {
  createClientDataConverter,
  createDataConverter,
  createPayloadCodec,
  encryptedEncoding,
  payloadKeyIdField,
} from "./payload-codec.ts";

const text = new TextDecoder();
const bytes = new TextEncoder();
const { temporal } = proto;

const material = (fill: number) => new Uint8Array(32).fill(fill);

const key = material(3);
const ring = singleKey(key);

const payloadFor = (value: unknown) => defaultPayloadConverter.toPayload(value) as Payload;

const encodedKeyId = (payload: Payload) =>
  text.decode(payload.metadata?.[payloadKeyIdField] ?? new Uint8Array());

const legacyPayload = (key: Uint8Array, value: unknown): Payload => {
  const iv = randomBytes(12);
  const cipher = createCipheriv(cipherName, key, iv);
  const plain = temporal.api.common.v1.Payload.encode(payloadFor(value)).finish();
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    metadata: {
      encoding: bytes.encode(encryptedEncoding),
      cipher: bytes.encode(cipherName),
    },
    data: Buffer.concat([iv, cipher.getAuthTag(), encrypted]),
  };
};

describe("payload codec", () => {
  it("round-trips payloads through the default converter", async () => {
    const codec = createPayloadCodec(ring);
    const original = [
      payloadFor({ messageId: "msg_1" }),
      payloadFor("text"),
      payloadFor(undefined),
    ];

    const decoded = await codec.decode(await codec.encode(original));

    expect(decoded.map((payload) => defaultPayloadConverter.fromPayload(payload))).toEqual([
      { messageId: "msg_1" },
      "text",
      undefined,
    ]);
  });

  it("hides the content and original encoding from the server", async () => {
    const codec = createPayloadCodec(ring);

    const [encrypted] = await codec.encode([payloadFor({ messageId: "recipient@example.test" })]);
    assert(encrypted);

    expect(text.decode(encrypted.metadata?.encoding ?? new Uint8Array())).toBe(encryptedEncoding);
    expect(encodedKeyId(encrypted)).toBe("1");
    expect(Object.keys(encrypted.metadata ?? {}).sort()).toEqual([
      "cipher",
      "encoding",
      payloadKeyIdField,
    ]);
    expect(Buffer.from(encrypted.data ?? new Uint8Array()).includes("recipient@example.test")).toBe(
      false,
    );
  });

  it("uses a fresh nonce for identical payloads", async () => {
    const codec = createPayloadCodec(ring);
    const [first, second] = await codec.encode([payloadFor("same"), payloadFor("same")]);

    expect(Buffer.from(first?.data ?? []).equals(Buffer.from(second?.data ?? []))).toBe(false);
  });

  it("writes the previous payload shape for a bare key", async () => {
    const bare: Keyring = { ...ring, legacyWire: true };
    const [encrypted] = await createPayloadCodec(bare).encode([payloadFor("previous")]);
    assert(encrypted);

    expect(encrypted.metadata?.[payloadKeyIdField]).toBeUndefined();
    const [decoded] = await createPayloadCodec(bare).decode([encrypted]);
    assert(decoded);
    expect(defaultPayloadConverter.fromPayload(decoded)).toBe("previous");
    const [also] = await createPayloadCodec(ring).decode([encrypted]);
    assert(also);
    expect(defaultPayloadConverter.fromPayload(also)).toBe("previous");
  });

  it("writes with the active id and still decrypts a retired id", async () => {
    const retired = material(3);
    const rotated: Keyring = {
      activeId: "2",
      keys: new Map([
        ["2", material(8)],
        ["1", retired],
      ]),
    };
    const [previous] = await createPayloadCodec(singleKey(retired)).encode([payloadFor("kept")]);
    assert(previous);
    const [fresh] = await createPayloadCodec(rotated).encode([payloadFor("fresh")]);
    assert(fresh);

    expect(encodedKeyId(fresh)).toBe("2");
    const [kept] = await createPayloadCodec(rotated).decode([previous]);
    const [opened] = await createPayloadCodec(rotated).decode([fresh]);
    assert(kept);
    assert(opened);
    expect(defaultPayloadConverter.fromPayload(kept)).toBe("kept");
    expect(defaultPayloadConverter.fromPayload(opened)).toBe("fresh");
    await expect(
      createPayloadCodec(singleKey(material(8), "2")).decode([previous]),
    ).rejects.toThrow("Unknown encryption key.");
  });

  it("decrypts history written before key ids with key 1 only", async () => {
    const retired = material(3);
    const rotated: Keyring = {
      activeId: "2",
      keys: new Map([
        ["2", material(8)],
        ["1", retired],
      ]),
    };

    const [decoded] = await createPayloadCodec(rotated).decode([legacyPayload(retired, "legacy")]);
    assert(decoded);
    expect(defaultPayloadConverter.fromPayload(decoded)).toBe("legacy");
    await expect(
      createPayloadCodec(singleKey(material(8), "2")).decode([legacyPayload(retired, "legacy")]),
    ).rejects.toThrow("Unknown encryption key.");
    await expect(
      createPayloadCodec(rotated).decode([legacyPayload(material(8), "other")]),
    ).rejects.toThrow();
  });

  it("rejects a substituted key id, a stripped key id, and an unknown or invalid id", async () => {
    const codec = createPayloadCodec(ring);
    const [encrypted] = await codec.encode([payloadFor("secret")]);
    assert(encrypted?.metadata);

    const substituted = {
      ...encrypted,
      metadata: { ...encrypted.metadata, [payloadKeyIdField]: bytes.encode("9") },
    };
    const stripped = { ...encrypted, metadata: { ...encrypted.metadata } };
    delete stripped.metadata[payloadKeyIdField];
    const invalid = {
      ...encrypted,
      metadata: { ...encrypted.metadata, [payloadKeyIdField]: bytes.encode("not an id") },
    };
    const reciphered = {
      ...encrypted,
      metadata: { ...encrypted.metadata, cipher: bytes.encode("aes-256-cbc") },
    };

    await expect(codec.decode([substituted])).rejects.toThrow("Unknown encryption key.");
    await expect(codec.decode([stripped])).rejects.toThrow();
    await expect(codec.decode([invalid])).rejects.toThrow("invalid key id");
    await expect(codec.decode([reciphered])).rejects.toThrow("unexpected cipher");
  });

  it("rejects payloads that are not encrypted", async () => {
    await expect(createPayloadCodec(ring).decode([payloadFor("plain")])).rejects.toThrow(
      "not encrypted",
    );
  });

  it("rejects payloads with no encoding, no cipher, or no data", async () => {
    const codec = createPayloadCodec(ring);
    const encodingOnly = { metadata: { encoding: bytes.encode(encryptedEncoding) } };
    const noData = {
      metadata: {
        encoding: bytes.encode(encryptedEncoding),
        cipher: bytes.encode(cipherName),
      },
    };

    await expect(codec.decode([{}])).rejects.toThrow("not encrypted");
    await expect(codec.decode([encodingOnly])).rejects.toThrow("unexpected cipher");
    await expect(codec.decode([noData])).rejects.toThrow();
  });

  it("rejects tampered data and payloads encrypted with another key", async () => {
    const codec = createPayloadCodec(ring);
    const [encrypted] = await codec.encode([payloadFor("secret")]);
    assert(encrypted?.data);
    const tampered = { ...encrypted, data: Buffer.from(encrypted.data) };
    const last = tampered.data.length - 1;
    const byte = tampered.data[last];
    assert(byte !== undefined);
    tampered.data[last] = byte ^ 1;

    await expect(codec.decode([tampered])).rejects.toThrow();
    await expect(createPayloadCodec(singleKey(material(4))).decode([encrypted])).rejects.toThrow();
  });

  it("requires a 32-byte key for every id, including the active one", () => {
    expect(() =>
      createPayloadCodec({ activeId: "1", keys: new Map([["1", new Uint8Array(16)]]) }),
    ).toThrow("32 bytes");
    expect(() =>
      createPayloadCodec({ activeId: "2", keys: new Map([["1", material(3)]]) }),
    ).toThrow("Unknown encryption key.");
    expect(() => singleKey(new Uint8Array(16))).toThrow("32 bytes");
  });
});

describe("failure conversion", () => {
  it("moves the message and stack trace into encoded attributes", () => {
    const failure = failureConverter.errorToFailure(
      new Error("recipient@example.test"),
      defaultPayloadConverter,
    );

    expect(failure.message).toBe("Encoded failure");
    expect(failure.stackTrace).toBe("");
    expect(failure.encodedAttributes).toBeDefined();
  });

  it("uses the same converter for the client and, by path, the worker", () => {
    const worker = createDataConverter(ring);
    const client = createClientDataConverter(ring);

    expect(worker.failureConverterPath).toMatch(/failure-converter\.ts$/u);
    expect(worker.payloadCodecs).toHaveLength(1);
    expect(client.payloadCodecs).toHaveLength(1);
    expect(Reflect.get(client, "failureConverter")).toBe(failureConverter);
  });
});

it("authenticates the record context of a pending handoff", () => {
  const data = Buffer.from("private token");
  const sealed = encryptBytes(key, data, "invitation-1");

  expect(decryptBytes(key, sealed, "invitation-1").equals(data)).toBe(true);
  expect(() => decryptBytes(key, sealed, "invitation-2")).toThrow();
  expect(() => decryptBytes(key, sealed, undefined)).toThrow();
  expect(() => encryptBytes(key, data, "")).toThrow("associated data");
});

it("rejects an empty envelope whose authentication tag was truncated", () => {
  const sealed = encryptBytes(key, Buffer.alloc(0), "invitation-1");

  for (const length of [16, 27]) {
    expect(() => decryptBytes(key, sealed.subarray(0, length), "invitation-1")).toThrow(
      "Invalid ciphertext length.",
    );
  }
});

it("round-trips an empty plaintext", () => {
  const plain = Buffer.alloc(0);
  const sealed = encryptBytes(key, plain, undefined);

  expect(sealed.byteLength).toBe(28);
  expect(decryptBytes(key, sealed, undefined).equals(plain)).toBe(true);
});
