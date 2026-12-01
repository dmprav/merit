import { expect, it, vi } from "vite-plus/test";

import { address, answer, fixture } from "../../../tests/turn-fixture";
import type { AssistantDecision } from "../../api/model";

it("releases the workspace provider slot when the chat is deleted during a model request", async () => {
  const ctx = await fixture();
  let finish!: (decision: AssistantDecision) => void;
  ctx.model.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const first = ctx.turns.advance(...address);
  await vi.waitFor(() => expect(ctx.model).toHaveBeenCalledOnce());
  expect(await ctx.turns.remove(...address)).toBe(true);
  finish(answer("Late reply."));
  await first;
  expect(ctx.admission.finish).toHaveBeenCalledWith(expect.anything(), "admission");
});
