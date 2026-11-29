import { assert, expect } from "vite-plus/test";

import { catalogTest } from "../catalog-trial";

catalogTest(
  "checks the recommendation confirmation against the persisted date",
  async ({ catalog }) => {
    const { grade, scripted, server } = await catalog("recommend-from-evidence");
    const confirmation = await scripted();
    expect((await grade(confirmation)).reply.status).toBe("partial");
    const withoutGuard = server.trace.map((call) =>
      call.name === "save_recommendation"
        ? { ...call, arguments: { ...call.arguments, expectedCurrentAssessment: undefined } }
        : call,
    );
    expect((await grade(confirmation, withoutGuard)).selection.length).toBeGreaterThan(0);
    for (const reply of ["Recommendation saved.", "Recommendation recorded on 1999-04-05."]) {
      const result = (await grade(reply)).reply;
      assert(result.status === "failed");
      expect(result.issue).toContain("recording date");
    }
  },
);

catalogTest("grades the recorded committee decision", async ({ catalog }) => {
  const { grade, scripted } = await catalog("record-decision");
  expect(await grade(await scripted())).toMatchObject({
    effects: [],
    reply: { status: "passed" },
  });
});
