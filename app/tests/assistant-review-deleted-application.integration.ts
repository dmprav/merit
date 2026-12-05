import { assert, expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { editFundingApplication } from "@merit/applications/server";
import { noApplicationWork } from "@merit/applications/testing";
import type { AssistantCommand } from "@merit/assistant/wire";
import { withDatabase, type Database } from "@merit/db";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { applicationReviewWork } from "@merit/reviews/server/integrations";

import { createAssistantHost, createAssistantRuntime } from "../src/server/assistant/host.server";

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
  groups: z.array(
    z.object({
      id: z.string(),
      actions: z.array(z.object({ id: z.string(), status: z.string() })),
    }),
  ),
});

it.for(["advance", "stop"] as const)(
  "settles an approved AI review after application deletion on %s",
  { timeout: 30_000 },
  async (operation, { db, database, runtime, rounds }) => {
    const address = await rounds.createApplication("Community gardens");

    const runner = <T>(operation: (db: Database) => Promise<T>) => withDatabase(runtime, operation);

    // The accepted run is never executed, so it stays queued as a slow worker leaves it.
    const dependencies = {
      database: runner,
      invitationOrigin: "https://merit.test",
      aiReviewProvider: { provider: "OpenAI", model: "scripted" },
      startReviewWork: async () => true,
      stopReviewWork: async () => {},
      startReviewerMessage: async () => true,
    };
    const model = { provider: "openai", apiKey: "test", model: "gpt-4.1-mini" } as const;
    const driver = createAssistantRuntime(dependencies, model);
    const host = createAssistantHost(
      {
        ...dependencies,
        notifyConversationStopped: async () => {},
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
    expect(
      (await command({ action: "set_consent", enabled: true }, { userId: "birch-manager" })).status,
    ).toBe(200);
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
    expect(
      (
        await command({
          action: "approve",
          id,
          previewId: group.id,
          actionIds: group.actions.map((action) => action.id),
        })
      ).status,
    ).toBe(202);
    await advance();
    expect((await read()).groups[0]?.actions[0]?.status).toBe("reviewing");

    // Deleting the in-preparation application also removes its queued review run.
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

    if (operation === "advance") {
      expect(await advance()).toBe("progressed");
    } else {
      expect((await command({ action: "stop", id })).status).toBe(200);
    }
    const settled = await read();
    expect(settled.status).toBe(operation === "advance" ? "running" : "stopped");
    expect(settled.groups[0]?.actions[0]?.status).toBe("stopped");
  },
);
