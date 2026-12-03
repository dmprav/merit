import { describe, expect, it } from "vite-plus/test";

import { readInvitationKeyring, readPayloadKeyring, readTemporalConfig } from "./config.ts";
import { singleKey } from "./encryption/keyring.ts";

const productionKey = Buffer.alloc(32, 7).toString("base64");
const deployed = { TEMPORAL_ADDRESS: "temporal.example:7233", TEMPORAL_PAYLOAD_KEY: productionKey };

describe("local defaults", () => {
  it("connects to the Compose service in the default namespace without TLS", () => {
    const config = readTemporalConfig({}, { local: true });

    expect(config).toMatchObject({
      address: "127.0.0.1:7233",
      namespace: "default",
      apiKey: undefined,
      tls: false,
    });
    expect(config.payloadKeyring.activeId).toBe("1");
    expect(config.payloadKeyring.keys.get("1")?.byteLength).toBe(32);
  });

  it("treats blank settings, as left in an environment file, as unset", () => {
    const config = readTemporalConfig(
      {
        TEMPORAL_ADDRESS: "",
        TEMPORAL_NAMESPACE: " ",
        TEMPORAL_API_KEY: "",
        TEMPORAL_PAYLOAD_KEY: "",
        TEMPORAL_TLS_CA: "",
        TEMPORAL_TLS_CERT: " ",
        TEMPORAL_TLS_KEY: "",
        TEMPORAL_ALLOW_INSECURE: "",
      },
      { local: true },
    );

    expect(config).toMatchObject({ address: "127.0.0.1:7233", namespace: "default", tls: false });
  });

  it("lets settings override the defaults", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_NAMESPACE: "merit.abc12" },
      { local: true },
    );

    expect(config).toMatchObject({ address: "temporal.example:7233", namespace: "merit.abc12" });
    expect(
      Buffer.from(config.payloadKeyring.keys.get("1") ?? new Uint8Array()).toString("base64"),
    ).toBe(productionKey);
  });
});

const certificate = "-----BEGIN CERTIFICATE-----\\nQUFBQQ==\\n-----END CERTIFICATE-----";
const privateKey = "-----BEGIN PRIVATE KEY-----\\nQUFBQQ==\\n-----END PRIVATE KEY-----";
const normalizedCertificate = "-----BEGIN CERTIFICATE-----\nQUFBQQ==\n-----END CERTIFICATE-----";
const caBundle = [
  "-----BEGIN CERTIFICATE-----",
  "QUFBQQ==",
  "-----END CERTIFICATE-----",
  "-----BEGIN CERTIFICATE-----",
  "QkJCQg==",
  "-----END CERTIFICATE-----",
].join("\n");

const pemText = (tls: { ca?: Uint8Array; client?: { cert: Uint8Array; key: Uint8Array } }) => ({
  ca: tls.ca === undefined ? undefined : Buffer.from(tls.ca).toString(),
  cert: tls.client === undefined ? undefined : Buffer.from(tls.client.cert).toString(),
  key: tls.client === undefined ? undefined : Buffer.from(tls.client.key).toString(),
});

describe("deployed configuration", () => {
  it("uses TLS for a non-loopback address even without an API key", () => {
    expect(readTemporalConfig(deployed, { local: false })).toMatchObject({
      address: "temporal.example:7233",
      namespace: "default",
      apiKey: undefined,
      tls: true,
    });
  });

  it("requires an address", () => {
    expect(() =>
      readTemporalConfig({ TEMPORAL_PAYLOAD_KEY: productionKey }, { local: false }),
    ).toThrow("TEMPORAL_ADDRESS is required.");
  });

  it("requires a payload key so the published development key is never used", () => {
    expect(() =>
      readTemporalConfig({ TEMPORAL_ADDRESS: "temporal.example:7233" }, { local: false }),
    ).toThrow("TEMPORAL_PAYLOAD_KEY is required.");
  });

  it("implies TLS when an API key is set", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_API_KEY: "secret-token" },
      { local: false },
    );

    expect(config).toMatchObject({ apiKey: "secret-token", tls: true });
  });

  it("uses TLS when local mode is pointed at a remote address", () => {
    expect(readTemporalConfig(deployed, { local: true }).tls).toBe(true);
  });

  it("keeps plaintext for an IPv6 loopback address", () => {
    expect(
      readTemporalConfig({ ...deployed, TEMPORAL_ADDRESS: "[::1]:7233" }, { local: false }).tls,
    ).toBe(false);
  });

  it("requires TLS for a differently cased localhost", () => {
    expect(
      readTemporalConfig({ ...deployed, TEMPORAL_ADDRESS: "LOCALHOST:7233" }, { local: false }).tls,
    ).toBe(true);
  });

  it("allows plaintext to a remote address only by the exact insecure opt-in", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_ALLOW_INSECURE: "1" },
      { local: false },
    );

    expect(config.tls).toBe(false);
  });

  it("ignores the insecure opt-in on loopback", () => {
    expect(readTemporalConfig({ TEMPORAL_ALLOW_INSECURE: "1" }, { local: true }).tls).toBe(false);
  });

  it("refuses the insecure opt-in when an API key or TLS material is set", () => {
    expect(() =>
      readTemporalConfig(
        { ...deployed, TEMPORAL_ALLOW_INSECURE: "1", TEMPORAL_API_KEY: "secret-token" },
        { local: false },
      ),
    ).toThrow("TEMPORAL_ALLOW_INSECURE cannot be combined");
    expect(() =>
      readTemporalConfig(
        { ...deployed, TEMPORAL_ALLOW_INSECURE: "1", TEMPORAL_TLS_CA: certificate },
        { local: false },
      ),
    ).toThrow("TEMPORAL_ALLOW_INSECURE cannot be combined");
    expect(() =>
      readTemporalConfig(
        {
          ...deployed,
          TEMPORAL_ALLOW_INSECURE: "1",
          TEMPORAL_TLS_CERT: certificate,
          TEMPORAL_TLS_KEY: privateKey,
        },
        { local: false },
      ),
    ).toThrow("TEMPORAL_ALLOW_INSECURE cannot be combined");
  });

  it("uses a client certificate and private CA instead of the system trust store", () => {
    const config = readTemporalConfig(
      {
        ...deployed,
        TEMPORAL_TLS_CA: caBundle,
        TEMPORAL_TLS_CERT: certificate,
        TEMPORAL_TLS_KEY: privateKey,
      },
      { local: false },
    );

    expect(config.apiKey).toBeUndefined();
    if (config.tls === true || config.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(pemText(config.tls)).toEqual({
      ca: caBundle,
      cert: normalizedCertificate,
      key: "-----BEGIN PRIVATE KEY-----\nQUFBQQ==\n-----END PRIVATE KEY-----",
    });
  });

  it("keeps a CA or client certificate on a loopback connection", () => {
    const withCa = readTemporalConfig({ TEMPORAL_TLS_CA: certificate }, { local: true });
    if (withCa.tls === true || withCa.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(pemText(withCa.tls)).toEqual({
      ca: normalizedCertificate,
      cert: undefined,
      key: undefined,
    });

    const withClient = readTemporalConfig(
      { TEMPORAL_TLS_CERT: certificate, TEMPORAL_TLS_KEY: privateKey },
      { local: true },
    );
    if (withClient.tls === true || withClient.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(pemText(withClient.tls)).toEqual({
      ca: undefined,
      cert: normalizedCertificate,
      key: "-----BEGIN PRIVATE KEY-----\nQUFBQQ==\n-----END PRIVATE KEY-----",
    });
  });

  it("sends a client certificate without a private CA", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_TLS_CERT: certificate, TEMPORAL_TLS_KEY: privateKey },
      { local: false },
    );

    if (config.tls === true || config.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(config.apiKey).toBeUndefined();
    expect(pemText(config.tls)).toEqual({
      ca: undefined,
      cert: normalizedCertificate,
      key: "-----BEGIN PRIVATE KEY-----\nQUFBQQ==\n-----END PRIVATE KEY-----",
    });
  });

  it("sends an API key with a private CA", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_API_KEY: "secret-token", TEMPORAL_TLS_CA: certificate },
      { local: false },
    );

    if (config.tls === true || config.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(config.apiKey).toBe("secret-token");
    expect(pemText(config.tls)).toEqual({
      ca: normalizedCertificate,
      cert: undefined,
      key: undefined,
    });
  });

  it("uses TLS for an API key even on loopback", () => {
    expect(readTemporalConfig({ TEMPORAL_API_KEY: "secret-token" }, { local: true }).tls).toBe(
      true,
    );
  });

  it("replaces the system trust store when only a CA is set", () => {
    const config = readTemporalConfig(
      { ...deployed, TEMPORAL_TLS_CA: certificate },
      { local: false },
    );

    if (config.tls === true || config.tls === false) {
      throw new Error("Expected TLS material.");
    }
    expect(pemText(config.tls)).toEqual({
      ca: normalizedCertificate,
      cert: undefined,
      key: undefined,
    });
  });

  it("accepts either an API key or a client certificate", () => {
    expect(() =>
      readTemporalConfig(
        {
          ...deployed,
          TEMPORAL_API_KEY: "secret-token",
          TEMPORAL_TLS_CERT: certificate,
          TEMPORAL_TLS_KEY: privateKey,
        },
        { local: false },
      ),
    ).toThrow("either an API key or a client certificate");
  });
});

describe("validation", () => {
  it.each([
    ["an address without a port", { TEMPORAL_ADDRESS: "temporal.example" }, "TEMPORAL_ADDRESS"],
    [
      "an address with a scheme",
      { TEMPORAL_ADDRESS: "https://temporal.example:7233" },
      "TEMPORAL_ADDRESS",
    ],
    ["a namespace with spaces", { TEMPORAL_NAMESPACE: "my space" }, "TEMPORAL_NAMESPACE"],
    ["a key that is not base64", { TEMPORAL_PAYLOAD_KEY: "not base64!" }, "TEMPORAL_PAYLOAD_KEY"],
    [
      "an insecure opt-in other than 1",
      { TEMPORAL_ALLOW_INSECURE: "true" },
      "TEMPORAL_ALLOW_INSECURE",
    ],
    ["a certificate that is not PEM", { TEMPORAL_TLS_CERT: "secret-token" }, "TEMPORAL_TLS_CERT"],
    [
      "a certificate that ends before it begins",
      { TEMPORAL_TLS_CERT: "-----END CERTIFICATE-----\nQUFBQQ==" },
      "TEMPORAL_TLS_CERT",
    ],
    [
      "a certificate with two starts",
      { TEMPORAL_TLS_CERT: "-----BEGIN CERTIFICATE-----\n-----BEGIN CERTIFICATE-----" },
      "TEMPORAL_TLS_CERT",
    ],
    [
      "a certificate that never ends",
      { TEMPORAL_TLS_CERT: "-----BEGIN CERTIFICATE-----\nQUFBQQ==" },
      "TEMPORAL_TLS_CERT",
    ],
    [
      "a certificate body that is not base64",
      { TEMPORAL_TLS_CERT: "-----BEGIN CERTIFICATE-----\nnot pem!\n-----END CERTIFICATE-----" },
      "TEMPORAL_TLS_CERT",
    ],
    [
      "a client certificate without its key",
      { TEMPORAL_TLS_CERT: certificate },
      "TEMPORAL_TLS_CERT, TEMPORAL_TLS_KEY",
    ],
    [
      "a client key without its certificate",
      { TEMPORAL_TLS_KEY: privateKey },
      "TEMPORAL_TLS_CERT, TEMPORAL_TLS_KEY",
    ],
  ])("rejects %s", (_name, settings, name) => {
    expect(() => readTemporalConfig({ ...deployed, ...settings }, { local: false })).toThrow(name);
  });

  it("rejects a payload key of the wrong length", () => {
    expect(() =>
      readTemporalConfig(
        { ...deployed, TEMPORAL_PAYLOAD_KEY: Buffer.alloc(16).toString("base64") },
        { local: false },
      ),
    ).toThrow("32 bytes");
  });

  it("names invalid settings without echoing their values", () => {
    expect(() =>
      readTemporalConfig(
        { ...deployed, TEMPORAL_ADDRESS: "bad address secret-token" },
        { local: false },
      ),
    ).toThrow(/^Invalid Temporal configuration: TEMPORAL_ADDRESS\.$/u);
    expect(() =>
      readTemporalConfig(
        { ...deployed, TEMPORAL_TLS_KEY: "not-a-key secret-token" },
        { local: false },
      ),
    ).toThrow(/^Invalid Temporal configuration: TEMPORAL_TLS_KEY\.$/u);
  });
});

describe("keyring", () => {
  const older = Buffer.alloc(32, 4).toString("base64");
  const newer = Buffer.alloc(32, 5).toString("base64");

  const bytes = (encoded: string) => new Uint8Array(Buffer.from(encoded, "base64"));

  it("treats a bare key as id 1 and an explicit id as that id", () => {
    const bare = readPayloadKeyring(productionKey, { local: false });

    expect(bare.keys.get("1")).toEqual(bytes(productionKey));
    expect(bare.legacyWire).toBe(true);
    expect(readPayloadKeyring(`2:${newer}`, { local: false }).activeId).toBe("2");
    expect(readPayloadKeyring(`2:${newer}`, { local: false }).legacyWire).toBeUndefined();
    expect(readPayloadKeyring(`1:${productionKey}`, { local: false }).keys.get("1")).toEqual(
      bytes(productionKey),
    );
    expect(readPayloadKeyring(`1:${productionKey}`, { local: false }).legacyWire).toBeUndefined();
  });

  it("writes with the first id and keeps every later id", () => {
    const ring = readTemporalConfig(
      { ...deployed, TEMPORAL_PAYLOAD_KEY: `2:${newer},1:${older}` },
      { local: false },
    ).payloadKeyring;

    expect(ring.activeId).toBe("2");
    expect(ring.legacyWire).toBeUndefined();
    expect(ring.keys.get("2")).toEqual(new Uint8Array(32).fill(5));
    expect(ring.keys.get("1")).toEqual(new Uint8Array(32).fill(4));
  });

  it("reads the invitation key without Temporal settings and without the payload key", () => {
    const ring = readInvitationKeyring(productionKey, { local: false });

    expect(ring.activeId).toBe("1");
    expect(ring.legacyWire).toBe(true);
    expect(ring.keys.get("1")).toEqual(bytes(productionKey));
    expect(() => readInvitationKeyring(undefined, { local: false })).toThrow(
      "INVITATION_TOKEN_KEY is required.",
    );
    expect(() => readInvitationKeyring("   ", { local: false })).toThrow(
      "INVITATION_TOKEN_KEY is required.",
    );
    expect(readInvitationKeyring(undefined, { local: true }).keys.get("1")).not.toEqual(
      readPayloadKeyring(undefined, { local: true }).keys.get("1"),
    );
  });

  it("rejects malformed rings without echoing the secret", () => {
    const secret = `2:${newer},1:${older}`;
    expect(() => readPayloadKeyring(productionKey + " ", { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring("bad!", { local: false })).toThrow(
      "Invalid TEMPORAL_PAYLOAD_KEY",
    );
    expect(() =>
      readPayloadKeyring(`2:${Buffer.alloc(16).toString("base64")}`, { local: false }),
    ).toThrow("32 bytes");
    expect(() => readPayloadKeyring(`bad id:${newer}`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring(`:${newer}`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring(`${newer},${older}`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring(`2:${newer},2:${older}`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring(`2:${newer},`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() =>
      readPayloadKeyring(Array.from({ length: 9 }, () => `k:${newer}`).join(","), {
        local: false,
      }),
    ).toThrow(/^Invalid TEMPORAL_PAYLOAD_KEY\.$/u);
    expect(() => readPayloadKeyring(`2:${"A".repeat(5000)}`, { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => readPayloadKeyring(secret + " trailing", { local: false })).toThrow(
      /^Invalid TEMPORAL_PAYLOAD_KEY\.$/u,
    );
    expect(() => singleKey(new Uint8Array(16))).toThrow("32 bytes");
    expect(() => singleKey(new Uint8Array(32), "bad id")).toThrow("Invalid encryption key id.");
  });
});
