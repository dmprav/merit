import { Client, Connection } from "@temporalio/client";

import type { TemporalConfig, TemporalTls } from "./config.ts";
import { createClientDataConverter } from "./encryption/payload-codec.ts";

const tlsOptions = (tls: TemporalTls) => {
  if (tls === false || tls === true) {
    return tls;
  }
  return {
    ...(tls.ca === undefined ? {} : { serverRootCACertificate: Buffer.from(tls.ca) }),
    ...(tls.client === undefined
      ? {}
      : {
          clientCertPair: {
            crt: Buffer.from(tls.client.cert),
            key: Buffer.from(tls.client.key),
          },
        }),
  };
};

export const connectionOptions = ({ address, tls, apiKey }: TemporalConfig) => ({
  address,
  tls: tlsOptions(tls),
  ...(apiKey === undefined ? {} : { apiKey }),
});

/**
 * Create a workflow client. The connection opens on first use, so constructing it never
 * blocks or fails when Temporal is unreachable; each call to start work reports that.
 */
export const createWorkflowClient = (config: TemporalConfig) =>
  new Client({
    connection: Connection.lazy(connectionOptions(config)),
    namespace: config.namespace,
    dataConverter: createClientDataConverter(config.payloadKeyring),
  });

export type WorkflowClient = ReturnType<typeof createWorkflowClient>;
