import { assert, expect, it } from "vite-plus/test";

import { address, calls, fixture, ok, proposal } from "../../../tests/turn-fixture";

const acceptedRunId = "5807d735-0678-4628-a204-b686fa725839";

const acceptedReview = async () => {
  const ctx = await fixture();
  ctx.catalog.preview.mockImplementationOnce(async (name, input) => ({
    ...ok,
    preview: proposal(name, { ...input, runId: acceptedRunId }),
  }));
  ctx.model.mockResolvedValueOnce(calls("run_ai_review", "application"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  const actionIds = group.actions.map((item) => item.id);
  await ctx.turns.approve(...address, { previewId: group.id, actionIds });
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, kind: "reviewing" });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  return ctx;
};

const stoppedReview = async () => {
  const ctx = await acceptedReview();
  const running = await ctx.store.read(...address);
  assert(running);
  await ctx.store.save(...address, {
    revision: running.revision,
    checkpoint: { state: running.state, status: "stopped" },
  });
  return ctx;
};

it.each(["worker", "stop", "open"] as const)(
  "records a review saved before %s settles it as a committed execution outcome",
  async (settler) => {
    const ctx = settler === "open" ? await stoppedReview() : await acceptedReview();
    const resolveOutcome =
      settler === "stop" ? ctx.catalog.cancelReviewOutcome : ctx.catalog.readReviewOutcome;
    resolveOutcome.mockResolvedValueOnce({ ...ok, kind: "completed", result: { status: "ok" } });

    if (settler === "worker") {
      await ctx.run();
    } else {
      await ctx.turns[settler](...address);
      await ctx.turns.start(...address, { message: "What did the review find?" });
      await ctx.run();
    }

    expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
    expect(ctx.model.mock.calls.at(-1)?.[0].messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        name: "run_ai_review",
        result: { status: "ok", phase: "execution" },
      }),
    );
  },
);
