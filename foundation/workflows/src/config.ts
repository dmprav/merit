import { z } from "zod";

import { isLoopbackHostname } from "@merit/http";

import { readKeyring, type Keyring } from "./encryption/keyring.ts";

/**
 * Fixed keys for local development and preview only. They are public in the repository, so
 * they protect nothing; every other environment must supply its own payload and invitation keys.
 * The invitation key is a different value so a local process still exercises two secrets.
 */
const developmentPayloadKey = "bWVyaXQtbG9jYWwtZGV2ZWxvcG1lbnQta2V5ISEhISE=";
const developmentInvitationKey = "bWVyaXQtbG9jYWwtaW52aXRhdGlvbi1rZXkhISEhISE=";
const localAddress = "127.0.0.1:7233";

/** Treat blank settings, as left in an environment example, as unset. */
const setting = (schema: z.ZodType<string>) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    schema.optional(),
  );

const pemText = z.string().refine((value) => isPem(normalizePem(value)));

const environment = z.object({
  TEMPORAL_ADDRESS: setting(z.string().regex(/^[^\s/:]+:\d{1,5}$|^\[[0-9a-f:]+\]:\d{1,5}$/iu)),
  TEMPORAL_NAMESPACE: setting(z.string().regex(/^[A-Za-z0-9._-]{1,255}$/u)),
  TEMPORAL_API_KEY: setting(z.string()),
  TEMPORAL_PAYLOAD_KEY: setting(z.string()),
  /** PEM for a private CA. When set, it replaces the system trust store. */
  TEMPORAL_TLS_CA: setting(pemText),
  /** PEM client certificate for mutual TLS. Required together with the key. */
  TEMPORAL_TLS_CERT: setting(pemText),
  /** PEM client private key for mutual TLS. Required together with the certificate. */
  TEMPORAL_TLS_KEY: setting(pemText),
  /** Exact `1` allows plaintext to a non-loopback address. */
  TEMPORAL_ALLOW_INSECURE: setting(z.literal("1")),
});

type TemporalClientCertificate = {
  cert: Uint8Array;
  key: Uint8Array;
};

/**
 * `false` is plaintext. `true` is TLS with the system trust store. An object is TLS
 * with a private CA, a client certificate, or both.
 */
export type TemporalTls =
  | boolean
  | { ca: Uint8Array | undefined; client: TemporalClientCertificate | undefined };

export type TemporalConfig = {
  /** `host:port` of the Temporal frontend (gRPC). */
  address: string;
  namespace: string;
  /** Hosted-service credential. It is sent only over TLS. */
  apiKey: string | undefined;
  tls: TemporalTls;
  /** Keyring for every workflow payload. The active id encrypts new payloads. */
  payloadKeyring: Keyring;
};

const normalizePem = (value: string) =>
  value.replaceAll("\\n", "\n").replaceAll("\r\n", "\n").trim();

/** One or more PEM blocks, separated by a single newline. A bundle is several certificates. */
const isPem = (value: string) => {
  const blocks = value.match(
    /-----BEGIN ([A-Z0-9 ]+)-----\n(?:[A-Za-z0-9+/=]+\n)*-----END \1-----/gu,
  );
  return blocks !== null && blocks.join("\n") === value;
};

const pemBytes = (value: string) => new Uint8Array(Buffer.from(normalizePem(value)));

const addressHost = (address: string) => address.slice(0, address.lastIndexOf(":"));

const clientCertificate = (
  cert: string | undefined,
  key: string | undefined,
): TemporalClientCertificate | undefined => {
  if (cert === undefined && key === undefined) {
    return undefined;
  }
  if (cert === undefined || key === undefined) {
    throw new Error("Invalid Temporal configuration: TEMPORAL_TLS_CERT, TEMPORAL_TLS_KEY.");
  }
  return { cert: pemBytes(cert), key: pemBytes(key) };
};

const rejectInsecureCredentials = (
  allowInsecure: boolean,
  apiKey: string | undefined,
  client: TemporalClientCertificate | undefined,
  ca: Uint8Array | undefined,
) => {
  if (apiKey !== undefined && client !== undefined) {
    throw new Error("Temporal accepts either an API key or a client certificate.");
  }
  if (allowInsecure && (apiKey !== undefined || client !== undefined || ca !== undefined)) {
    throw new Error("TEMPORAL_ALLOW_INSECURE cannot be combined with an API key or TLS material.");
  }
};

/**
 * Plaintext only for loopback, or for a non-loopback address that explicitly opts out
 * and carries no credential. Every other address uses TLS.
 */
const transport = (
  address: string,
  allowInsecure: boolean,
  apiKey: string | undefined,
  ca: Uint8Array | undefined,
  client: TemporalClientCertificate | undefined,
): TemporalTls => {
  const plaintext =
    (isLoopbackHostname(addressHost(address)) || allowInsecure) &&
    apiKey === undefined &&
    ca === undefined &&
    client === undefined;
  if (plaintext) {
    return false;
  }
  if (ca === undefined && client === undefined) {
    return true;
  }
  return { ca, client };
};

/**
 * Read Temporal settings from the server environment.
 *
 * `local` selects the loopback address and the development payload key when settings are
 * absent. Outside local development the address and payload key are required, so a
 * deployment cannot silently talk to localhost or use the published key. Transport
 * security follows the address, not `local`: plaintext is loopback unless
 * `TEMPORAL_ALLOW_INSECURE=1`.
 */
export const readTemporalConfig = (
  env: Readonly<Record<string, string | undefined>>,
  { local }: { local: boolean },
): TemporalConfig => {
  const parsed = environment.safeParse(env);
  if (!parsed.success) {
    // Name the settings, never their values: they can include credentials.
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`Invalid Temporal configuration: ${names.join(", ")}.`);
  }
  const {
    TEMPORAL_ADDRESS,
    TEMPORAL_NAMESPACE,
    TEMPORAL_API_KEY,
    TEMPORAL_PAYLOAD_KEY,
    TEMPORAL_TLS_CA,
    TEMPORAL_TLS_CERT,
    TEMPORAL_TLS_KEY,
    TEMPORAL_ALLOW_INSECURE,
  } = parsed.data;
  const address = TEMPORAL_ADDRESS ?? (local ? localAddress : undefined);
  if (!address) {
    throw new Error("TEMPORAL_ADDRESS is required.");
  }
  const client = clientCertificate(TEMPORAL_TLS_CERT, TEMPORAL_TLS_KEY);
  const ca = TEMPORAL_TLS_CA === undefined ? undefined : pemBytes(TEMPORAL_TLS_CA);
  const allowInsecure = TEMPORAL_ALLOW_INSECURE === "1";
  rejectInsecureCredentials(allowInsecure, TEMPORAL_API_KEY, client, ca);
  return {
    address,
    namespace: TEMPORAL_NAMESPACE ?? "default",
    apiKey: TEMPORAL_API_KEY,
    tls: transport(address, allowInsecure, TEMPORAL_API_KEY, ca, client),
    payloadKeyring: readPayloadKeyring(TEMPORAL_PAYLOAD_KEY, { local }),
  };
};

const keyringOptions = (name: string, localKey: string) => ({ name, localKey });

/** Workflow payloads. A bare key is id `1`; `id:base64` entries write with the first id. */
export const readPayloadKeyring = (setting: string | undefined, { local }: { local: boolean }) =>
  readKeyring(setting, { local, ...keyringOptions("TEMPORAL_PAYLOAD_KEY", developmentPayloadKey) });

/**
 * Organization-invitation handoffs. Independent of the payload key, so a codec server
 * that can read workflow history cannot derive the token envelopes.
 */
export const readInvitationKeyring = (setting: string | undefined, { local }: { local: boolean }) =>
  readKeyring(setting, {
    local,
    ...keyringOptions("INVITATION_TOKEN_KEY", developmentInvitationKey),
  });
