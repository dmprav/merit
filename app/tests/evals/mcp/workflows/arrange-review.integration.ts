import { expect } from "vite-plus/test";

import { catalogTest } from "../catalog-trial";
import { gradeSelection } from "../tool-selection";

catalogTest(
  "grades the sent invitation with or without a status lookup",
  async ({ catalog, database }) => {
    const { item, scenario, scripted, server, grade } = await catalog("arrange-review");
    const reply = await scripted();
    const calls = server.trace.map(({ name }) => name);
    expect(calls.filter((name) => name === "request_review" || name === "invite_reviewer")).toEqual(
      ["request_review", "invite_reviewer"],
    );
    expect(calls).not.toContain("list_application_reviewers");
    expect(gradeSelection(item, scenario, server.trace)).toEqual([]);
    expect((await grade(reply)).effects).toEqual([]);

    const updated = await database.client.query(
      "update reviewer_messages set status = 'failed' where kind = 'invitation' and recipient = $1",
      ["priya@example.test"],
    );
    expect(updated.rowCount).toBe(1);
    expect((await grade(reply)).effects).toEqual([expect.stringContaining("sent")]);
  },
);

catalogTest("grades the requested invitation draft", async ({ catalog }) => {
  const { grade, scripted } = await catalog("reserve-write-invite");
  expect(await grade(await scripted())).toMatchObject({
    effects: [],
    reply: { status: "passed" },
  });
});
