import { z } from "zod";

import type {
  ProviderAttempt,
  ProviderAttemptResult,
} from "@merit/organizations/domain/provider-attempt";

import { readBoundedBody } from "../http/bounded-body.server";
import type { AiProviderConfig } from "../runtime-config.server";

const timeoutMs = 90_000;
const replyLimit = 1_048_576;
// Provider-reported metadata is optional and is never part of completion validation.
export const providerIdentifier = /^[a-zA-Z0-9._:-]{1,200}$/;
export const receiptCount = z.number().int().min(0).max(2_147_483_647).optional();
export const tokenCount = receiptCount.catch(undefined);

const readReply = async (response: Response, limit = replyLimit): Promise<unknown> => {
  if (!response.body) {
    throw new Error("Provider returned no response body.");
  }
  const read = await readBoundedBody(response.body, limit);
  if (read.status !== "ok") {
    throw new Error("Provider response exceeded its limit.");
  }
  return JSON.parse(read.body.toString("utf8"));
};

const retryAfterMs = (header: string | null) => {
  if (!header || header.length > 64) {
    return undefined;
  }
  const date = new Date(header);
  const ms = /^\d+$/.test(header)
    ? Number(header) * 1000
    : date.toUTCString() === header
      ? date.getTime() - Date.now()
      : NaN;
  return Number.isFinite(ms) ? Math.min(86_400_000, Math.max(0, ms)) : undefined;
};

type ReplyMetadata = Partial<Omit<ProviderAttemptResult, "outcome">>;

type ProviderProtocol = {
  url: string;
  headers: Record<string, string>;
  requestIdHeader: string;
  encodeBody: (body: Record<string, unknown>, maxOutputTokens: number) => Record<string, unknown>;
  readMetadata: (reply: unknown) => ReplyMetadata | undefined;
};

const recordHeaders = (attempt: ProviderAttempt, response: Response, requestIdHeader: string) => {
  const requestId = response.headers.get(requestIdHeader);
  attempt.record({
    httpStatus: response.status,
    requestId: requestId && providerIdentifier.test(requestId) ? requestId : undefined,
    retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
  });
};

const recordReplyMetadata = (
  attempt: ProviderAttempt,
  reply: unknown,
  protocol: ProviderProtocol,
) => {
  const metadata = protocol.readMetadata(reply);
  if (metadata) {
    attempt.record(metadata);
  }
};

const recordErrorMetadata = async (
  attempt: ProviderAttempt,
  response: Response,
  protocol: ProviderProtocol,
) => {
  try {
    recordReplyMetadata(attempt, await readReply(response, 16_384), protocol);
  } catch {
    // A malformed or oversized error body does not replace the known HTTP outcome.
  }
};

/** One call. The handle was committed before this dispatch, which still runs under the consent lock. */
export const createProviderTransport =
  (config: Pick<AiProviderConfig, "apiKey" | "model">, protocol: ProviderProtocol) =>
  async (
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    attempt: ProviderAttempt | undefined,
    maxOutputTokens = 8192,
  ): Promise<unknown> => {
    if (!attempt || !config.apiKey || !config.model) {
      throw new Error("Provider is unavailable.");
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const started = performance.now();
    let sent = false;
    let failure: ProviderAttemptResult["outcome"] = "network_error";
    try {
      const payload = JSON.stringify(
        protocol.encodeBody({ ...body, model: config.model }, maxOutputTokens),
      );
      requestSignal.throwIfAborted();
      await attempt.reserve({ inputBytes: Buffer.byteLength(payload), maxOutputTokens });

      const send = async () => {
        requestSignal.throwIfAborted();
        attempt.start();
        sent = true;
        return fetch(protocol.url, {
          method: "POST",
          redirect: "error",
          signal: requestSignal,
          headers: { ...protocol.headers, "Content-Type": "application/json" },
          body: payload,
        });
      };

      const { response: pending } = attempt.dispatch
        ? await attempt.dispatch(send)
        : { response: send() };
      const response = await pending;
      recordHeaders(attempt, response, protocol.requestIdHeader);
      if (!response.ok) {
        failure = "http_error";
        await recordErrorMetadata(attempt, response, protocol);
        throw new Error("Provider request failed.");
      }
      failure = "invalid_response";
      const reply = await readReply(response);
      attempt.record({ elapsedMs: Math.round(performance.now() - started) });
      recordReplyMetadata(attempt, reply, protocol);
      return reply;
    } catch (error) {
      if (failure !== "http_error" && requestSignal.aborted) {
        failure =
          timeout.aborted && requestSignal.reason === timeout.reason ? "timeout" : "cancelled";
      }
      await attempt.finish(sent ? failure : "not_sent");
      throw error;
    }
  };
