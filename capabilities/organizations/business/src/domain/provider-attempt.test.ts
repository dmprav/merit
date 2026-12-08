import { assert, expect, it, vi } from "vite-plus/test";

import {
  providerAttemptFeatures,
  providerAttemptOutcomes,
  providerHandoff,
  type ProviderAttempt,
} from "./provider-attempt";

it("keeps historical provider receipts classifiable by feature and terminal outcome", () => {
  expect(new Set(providerAttemptFeatures)).toEqual(new Set(["assistant", "ai_review"]));
  expect(new Set(providerAttemptOutcomes)).toEqual(
    new Set([
      "succeeded",
      "http_error",
      "network_error",
      "timeout",
      "cancelled",
      "invalid_response",
      "invalid_output",
      "criteria_mismatch",
      "unverifiable_citation",
      "amount_exceeds_request",
      "not_sent",
    ]),
  );
});

const receipt = () =>
  ({
    provider: "openai",
    reserve: vi.fn(async () => {}),
    start: vi.fn(),
    record: vi.fn(),
    finish: vi.fn(async () => {}),
  }) satisfies ProviderAttempt;

const bounds = { inputBytes: 100, maxOutputTokens: 10 };

it("releases the spend reservation and accounting after preparation commits", async () => {
  const source = receipt();
  const handoff = providerHandoff(source, async (send) => send());
  const reserved = handoff.attempt.reserve(bounds);
  const finished = handoff.attempt.finish("succeeded");
  expect(source.reserve).not.toHaveBeenCalled();
  expect(source.finish).not.toHaveBeenCalled();

  handoff.prepared(true);
  await Promise.all([reserved, finished]);
  expect(source.reserve).toHaveBeenCalledExactlyOnceWith(bounds);
  expect(source.finish).toHaveBeenCalledExactlyOnceWith("succeeded");
  assert(handoff.attempt.dispatch);
  const { response } = await handoff.attempt.dispatch(async () => "answer");
  expect(await response).toBe("answer");
  await handoff.committed();
});

it("records a failed preparation without reserving spend", async () => {
  const source = receipt();
  const handoff = providerHandoff(source, vi.fn());
  handoff.prepared(false);
  await expect(handoff.attempt.reserve(bounds)).rejects.toThrow("preparation did not commit");
  await handoff.attempt.finish("not_sent");
  expect(source.reserve).not.toHaveBeenCalled();
  expect(source.finish).toHaveBeenCalledExactlyOnceWith("not_sent");
});

it.for([undefined, new Error("Handoff failed")])(
  "does not send when authorization ends before starting (%s)",
  async (failure) => {
    const handoff = providerHandoff(receipt(), async () => {
      if (failure) {
        throw failure;
      }
    });
    const send = vi.fn(async () => "answer");
    assert(handoff.attempt.dispatch);
    await expect(handoff.attempt.dispatch(send)).rejects.toThrow(failure ?? "no longer authorized");
    expect(send).not.toHaveBeenCalled();
  },
);

it("returns the request for accounting when the handoff fails after send", async () => {
  const handoff = providerHandoff(receipt(), async (send) => {
    send();
    throw new Error("Handoff failed");
  });
  assert(handoff.attempt.dispatch);
  const { response } = await handoff.attempt.dispatch(async () => {
    throw new Error("Request failed");
  });
  await expect(response).rejects.toThrow("Request failed");
  await expect(handoff.committed()).rejects.toThrow("Handoff failed");
});
