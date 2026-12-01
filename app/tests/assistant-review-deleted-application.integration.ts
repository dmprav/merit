import { assert, expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { editFundingApplication } from "@merit/applications/server";
import { noApplicationWork } from "@merit/applications/testing";
import { withDatabase, type Database } from "@merit/db";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { applicationReviewWork } from "@merit/reviews/server/integrations";

import { createAssistantHost, createAssistantRuntime } from "../src/server/assistant/host.server";
import type { AssistantCommand } from "../src/server/assistant/http.server";

const it = roundTest.extend("runtime", { scope: "file" }, async ({ database }) =>
  database.createRuntimeConnection(),
);

const calls = (name: string, input: Record<string, unknown>) =>
  Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [
            { type: "function", function: { name, arguments: JSON.stringify({ input }) } },
          ],
        },
      },
    ],
  });

const snapshot = z.object({
  status: z.string(),
  groups: z.array(z.object({ id: z.string(), actions: z.array(z.object({ status: z.string() })) })),
});

it(
  "settles an approved AI review action once its application is deleted",
  { timeout: 30_000 },
  async ({ db, database, runtime, rounds }) => {
    const address = await rounds.createApplication("Community gardens");

    const runner = <T>(operation: (db: Database) => Promise<T>) => withDatabase(runtime, operation);

    // The accepted run is never executed, so it stays queued as a slow worker leaves it.
    const dependencies = {
      database: runner,
      invitationOrigin: "https://merit.test",
      aiReviewProvider: { provider: "OpenAI", model: "scripted", review: vi.fn() },
      startReviewWork: async () => true,
      stopReviewWork: async () => {},
      startReviewerMessage: async () => true,
      startOrganizationInvitation: async () => true,
    };
    const model = { apiKey: "test", model: "scripted" };
    const driver = createAssistantRuntime(dependencies, model);
    const host = createAssistantHost(
      {
        ...dependencies,
        cancelConversation: async () => {},
        wakeConversation: async () => true,
      },
      model,
    );

    const command = (input: AssistantCommand, who = actor) =>
      host.command(who, workspaceSlug, input, new AbortController().signal);

    const fetchModel = vi.fn<typeof fetch>();

    vi.stubGlobal("fetch", fetchModel);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    await database.client.query(
      "insert into memberships (organization_id, user_id, role, administration) values ('alder','birch-manager','member','administrator')",
    );
    await command({ action: "set_consent", enabled: true }, { userId: "birch-manager" });
    const { id } = z
      .object({ id: z.string() })
      .parse(await (await command({ action: "create" })).json());

    const read = async () => snapshot.parse(await (await command({ action: "open", id })).json());

    const advance = () => driver.turns.advance(actor, workspaceSlug, id);

    fetchModel.mockResolvedValueOnce(calls("run_ai_review", { applicationId: address.publicId }));
    expect((await command({ action: "start", id, message: "Run an AI review." })).status).toBe(202);
    await advance();
    const [group] = (await read()).groups;
    assert(group);
    expect((await command({ action: "approve", id, previewId: group.id })).status).toBe(202);
    await advance();
    expect((await read()).groups[0]?.actions[0]?.status).toBe("reviewing");

    // Another manager deletes the in-preparation application; its queued run cascades away.
    const { rows } = await database.client.query<{ revision: number }>(
      "select revision from application_cases where id = $1",
      [address.publicId],
    );
    expect(
      await editFundingApplication(
        db,
        actor,
        { ...address, expectedRevision: rows[0]?.revision ?? 0, change: { action: "delete" } },
        { ...noApplicationWork, reviews: applicationReviewWork },
      ),
    ).toMatchObject({ status: "ok" });

    // No review can ever be saved, so the turn must not wait on it forever, and Stop must work.
    expect(await advance()).not.toBe("waiting");
    const stopped = await command({ action: "stop", id });
    expect(stopped.status).toBe(200);
    expect((await read()).groups[0]?.actions[0]?.status).not.toBe("reviewing");
  },
);
