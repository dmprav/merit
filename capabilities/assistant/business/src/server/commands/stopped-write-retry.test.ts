import { assert, expect, it } from "vite-plus/test";

import { address, calls, fixture, ok, proposal } from "../../../tests/turn-fixture";

it("retries a failed write in a stopped chat without calling the model again", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    kind: "failed",
    result: { status: "invalid" },
    retry: proposal("invite", { to: "only" }),
  });
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await ctx.turns.approve(...address, {
    previewId: group.id,
    actionIds: group.actions.map((item) => item.id),
  });
  await ctx.run();
  await ctx.turns.stop(...address);
  const failed = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(failed);
  expect(failed).toMatchObject({ status: "failed", canRetry: true });

  // Stop ended assistant work: the person may still retry the failed write itself.
  await ctx.turns.retry(...address, { previewId: group.id, actionId: failed.id });
  const retried = (await ctx.open())?.groups[1];
  assert.isDefined(retried);
  const modelCalls = ctx.model.mock.calls.length;
  ctx.model.mockResolvedValue(calls("invite", "new person"));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "completed" });
  await ctx.turns.approve(...address, {
    previewId: retried.id,
    actionIds: retried.actions.map((item) => item.id),
  });
  await ctx.run();

  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  const chat = await ctx.open();
  expect(chat?.groups[1]?.actions[0]?.status).toBe("succeeded");
  expect(chat?.status).toBe("stopped");
});
