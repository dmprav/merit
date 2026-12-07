import { assert, expect, it } from "vite-plus/test";

import { address, calls, fixture, ok, proposal } from "../../../tests/turn-fixture";

const runId = "5807d735-0678-4628-a204-b686fa725839";

const acceptedReview = async () => {
  const ctx = await fixture();
  ctx.catalog.preview.mockImplementationOnce(async (name, input) => ({
    ...ok,
    preview: proposal(name, { ...input, runId }),
  }));
  ctx.model.mockResolvedValueOnce(calls("run_ai_review", "application"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  const actionIds = group.actions.map((action) => action.id);
  await ctx.turns.approve(...address, { previewId: group.id, actionIds });
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, kind: "reviewing" });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  return ctx;
};

it.each(["unconfirmed", "failed"])(
  "reports a review whose provider attempt already ended %s as failed and retryable when Stop settles it",
  async (state) => {
    const ctx = await acceptedReview();
    ctx.catalog.cancelReviewOutcome.mockImplementationOnce(async (approved) => ({
      ...ok,
      kind: "failed",
      result: { status: state },
      retry: approved,
    }));

    const stopped = await ctx.turns.stop(...address);

    expect(stopped).toMatchObject({
      status: "stopped",
      groups: [{ actions: [{ status: "failed", canRetry: true, result: { status: state } }] }],
    });
    expect(stopped?.progress.at(-1)).toMatchObject({ name: "run_ai_review", status: state });
  },
);
