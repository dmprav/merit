import { assert, expect, it } from "vite-plus/test";

import { address, calls, fixture, ok } from "../../../tests/turn-fixture";

it("resends a failed email from a failed turn and records its outcome without calling the model", async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "only" } as const;
  ctx.model
    .mockResolvedValueOnce(calls("invite", "only"))
    .mockRejectedValueOnce(new Error("Provider unavailable"));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "delivering", delivery });
  ctx.catalog.deliver.mockResolvedValue("failed");
  await ctx.run();
  const pending = (await ctx.open())?.groups[0];
  assert.isDefined(pending);
  await ctx.turns.approve(...address, {
    previewId: pending.id,
    actionIds: pending.actions.map((action) => action.id),
  });
  await ctx.run();
  const before = await ctx.open();
  expect(before?.status).toBe("failed");
  const action = before?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  const modelCalls = ctx.model.mock.calls.length;
  ctx.model.mockResolvedValueOnce(calls("invite", "someone else"));
  ctx.catalog.deliver.mockResolvedValue("sent");

  await ctx.turns.retry(...address, { previewId: pending.id, actionId: action.id });
  await ctx.run();

  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  expect(await ctx.open()).toMatchObject({
    status: "failed",
    messages: before?.messages,
    groups: [{ actions: [{ status: "succeeded", result: { delivery: "sent" } }] }],
  });
});
