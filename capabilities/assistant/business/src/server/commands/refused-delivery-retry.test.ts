import { assert, expect, it } from "vite-plus/test";

import { address, answer, calls, fixture, ok } from "../../../tests/turn-fixture";

const approve = async (ctx: Awaited<ReturnType<typeof fixture>>, previewId: string) => {
  const group = (await ctx.open())?.groups.find((item) => item.id === previewId);
  const actionIds =
    group?.actions.filter((item) => item.status === "waiting").map((item) => item.id) ?? [];
  return ctx.turns.approve(...address, { previewId, actionIds });
};

// Reviews refuses a reset for good once the invitation expired, the round ended, the assignment
// was cancelled, or a newer message of the same kind was sent from the application page.
it("stops offering Retry for an email that Reviews refused to send again", async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "superseded" } as const;
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValue(answer("Done."));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "delivering", delivery });
  ctx.catalog.deliver.mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });

  ctx.catalog.retryDelivery.mockResolvedValue(false);
  await ctx.turns
    .retry(...address, { previewId: group.id, actionId: action.id })
    .catch(() => undefined);

  // Reopening the chat must not show the same Retry, which can only answer "conversation changed".
  expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
    status: "failed",
    canRetry: false,
  });
});
