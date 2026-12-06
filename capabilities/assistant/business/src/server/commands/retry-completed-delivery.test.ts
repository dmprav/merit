import { assert, expect, it } from "vite-plus/test";

import { address, answer, calls, fixture, ok } from "../../../tests/turn-fixture";

it("retries an earlier turn's failed email after a later turn completed without calling the model", async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "only" } as const;
  ctx.model
    .mockResolvedValueOnce(calls("invite", "only"))
    .mockResolvedValueOnce(answer("The invitation email failed."))
    .mockResolvedValueOnce(answer("Nothing else is due."));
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
  expect((await ctx.open())?.status).toBe("completed");

  // A later, unrelated turn completes.
  await ctx.turns.start(...address, { message: "Anything else?" });
  await ctx.run();
  expect((await ctx.open())?.status).toBe("completed");
  const modelCalls = ctx.model.mock.calls.length;

  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  ctx.model.mockResolvedValue(calls("invite", "someone else"));
  ctx.catalog.deliver.mockResolvedValue("sent");
  await ctx.turns.retry(...address, { previewId: group.id, actionId: action.id });
  await ctx.run();

  // Resending the earlier email does not put the assistant back to work on the old request.
  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  const chat = await ctx.open();
  expect(chat?.status).toBe("completed");
  expect(chat?.groups[0]?.actions[0]?.status).toBe("succeeded");
});
