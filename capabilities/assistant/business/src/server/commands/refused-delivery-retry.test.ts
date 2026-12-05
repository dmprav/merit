import { assert, expect, it } from "vite-plus/test";

import { address, answer, calls, fixture, ok } from "../../../tests/turn-fixture";
import { AssistantTurnConflict } from "./turns";

// Reviews refuses to reset a failed message once its round has ended, its invitation is no longer
// `invited`, or a newer message replaced it (reviewer-message.ts resetFailedReviewerMessage). A
// retry Merit refused resent nothing, so it must not restart the conversation or call the model.
it("rejects a delivery retry that Reviews refused to reset and leaves the conversation as it was", async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "only" } as const;
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValue(answer("Done."));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "delivering", delivery });
  ctx.catalog.deliver.mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await ctx.turns.approve(...address, {
    previewId: group.id,
    actionIds: group.actions.map((item) => item.id),
  });
  await ctx.run();
  const before = await ctx.open();
  const action = before?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  const modelCalls = ctx.model.mock.calls.length;

  // The reset matched no retryable message: nothing goes back to pending.
  ctx.catalog.retryDelivery.mockResolvedValue(false as never);
  await expect(
    ctx.turns.retry(...address, { previewId: group.id, actionId: action.id }),
  ).rejects.toBeInstanceOf(AssistantTurnConflict);

  const after = await ctx.open();
  expect(after?.status).toBe(before?.status);
  expect(after?.groups[0]?.actions[0]).toMatchObject({ status: "failed" });
  await ctx.run();
  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
});
