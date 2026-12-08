import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { criteriaVersionSchema } from "@merit/rounds/domain";

import { actor, endpoint, connect } from "../../tests/client";
import { testOperations } from "../../tests/operations";
import { handleWorkspaceMcp } from "../index";

const id = "k7m2p9x4n6rt";
const contactId = "00000000-0000-4000-a000-000000000001";

const round = {
  roundId: id,
  title: "Round",
  preparationRevision: 2,
  criteriaVersion: criteriaVersionSchema.parse(1),
  budget: { minorUnits: "9007199254740993", currency: "EUR" as const },
  applicationCount: 2,
  managerUserId: "test-manager",
  managerNeedsReassignment: false,
  totals: {
    requested: { minorUnits: "1000", currency: "EUR" as const },
    unknownRequests: 1,
    withdrawnApplications: 0,
    proposed: { minorUnits: "0", currency: "EUR" as const },
    remaining: { minorUnits: "9007199254740993", currency: "EUR" as const },
    committed: { minorUnits: "2", currency: "EUR" as const },
    available: { minorUnits: "9007199254740991", currency: "EUR" as const },
  },
};

describe("workspace MCP contracts", () => {
  it("publishes the explicit workflow tools under unique names", async () => {
    const client = await connect(testOperations());
    try {
      const names = (await client.tools()).map((tool) => tool.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toEqual(
        expect.arrayContaining([
          "list_applications",
          "list_workspace_activity",
          "search_workspace",
          "get_application_content",
          "start_application_revision",
          "publish_application_revision",
          "withdraw_application",
          "reinstate_application",
          "delete_application",
          "request_review",
          "record_assessment",
          "archive_contact",
          "list_team_members",
          "start_demo",
          "submit_reviewer_assessment",
        ]),
      );
    } finally {
      await client.close();
    }
  });
  it("keeps unregistered tool names out of analytics", async () => {
    const captureMcpToolFinished = vi.fn();
    const client = await connect({ ...testOperations(), captureMcpToolFinished });
    try {
      await expect(client.callTool("unregistered_name", {})).rejects.toThrow();
      expect(captureMcpToolFinished).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
  it("returns a round with exact financial totals and its canonical URL", async () => {
    const operations = testOperations();
    vi.mocked(operations.grantmaking.readRound).mockResolvedValue({ status: "ok", round });
    const captureMcpToolFinished = vi.fn();
    const client = await connect({ ...operations, captureMcpToolFinished });
    try {
      const result = await client.callTool("get_funding_round", {
        workspaceSlug: "alder",
        roundId: id,
      });
      expect(captureMcpToolFinished.mock.calls).toEqual([["get_funding_round", "ok"]]);
      expect(result.structuredContent).toEqual({
        status: "ok",
        round,
        url: `http://localhost:3000/app/alder/rounds/${id}`,
      });
    } finally {
      await client.close();
    }
  });
  it.each([
    { fields: {}, issue: "roundId" },
    { fields: { roundId: id, userId: "other" }, issue: 'Unrecognized key: "userId"' },
    {
      fields: { roundId: id, clerkUserId: "seed_birch" },
      issue: 'Unrecognized key: "clerkUserId"',
    },
  ])("rejects round request $fields before reading the round", async ({ fields, issue }) => {
    const operations = testOperations();
    const captureMcpToolFinished = vi.fn();
    const client = await connect({ ...operations, captureMcpToolFinished });
    try {
      const result = await client.callTool("get_funding_round", {
        workspaceSlug: "alder",
        ...fields,
      });
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty("structuredContent");
      expect(result.content).toHaveProperty([0, "text"], expect.stringContaining(issue));
      expect(operations.grantmaking.readRound).not.toHaveBeenCalled();
      expect(captureMcpToolFinished.mock.calls).toEqual([["get_funding_round", "invalid_input"]]);
    } finally {
      await client.close();
    }
  });
  it.each([
    ["create_funding_round", "grants:write", ["workspace:read"]],
    ["end_funding_round", "grants:write", ["workspace:read"]],
    ["confirm_decision_conditions", "grants:write", ["workspace:read"]],
    ["delete_application", "grants:write", ["workspace:read"]],
    ["record_committee_decision", "grants:write", ["workspace:read"]],
    ["invite_reviewer", "grants:write", ["workspace:read"]],
    ["get_application_content", "workspace:read", ["grants:write"]],
    ["list_my_reviews", "reviews:read", ["workspace:read", "grants:write"]],
    ["respond_to_review", "reviews:write", ["workspace:read", "grants:write", "reviews:read"]],
    ["get_funding_round_closure", "workspace:read", ["grants:write"]],
    ["list_workspace_activity", "workspace:read", ["grants:write"]],
    ["run_ai_review", "grants:write", ["workspace:read"]],
    ["get_ai_review_run", "workspace:read", ["grants:write"]],
    ["cancel_ai_review_run", "grants:write", ["workspace:read"]],
    ["read_ai_reviews", "workspace:read", ["grants:write"]],
    ["get_reviewer_assignment", "reviews:read", ["workspace:read", "grants:write"]],
    ["submit_reviewer_assessment", "reviews:write", ["workspace:read", "grants:write"]],
    ["start_demo", "onboarding:write", ["workspace:read", "grants:write"]],
  ])(
    "challenges %s for the %s scope before executing any operation",
    async (name, scope, granted) => {
      const operations = testOperations();
      const captureMcpToolFinished = vi.fn();
      const response = await handleWorkspaceMcp(
        new Request(endpoint, {
          method: "POST",
          headers: {
            host: endpoint.host,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-11-25",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: {} },
          }),
        }),
        endpoint.href,
        {
          ...operations,
          captureMcpToolFinished,
          authenticate: async () => ({ ...actor, scopes: granted }),
        },
      );
      const challenge = response.headers.get("WWW-Authenticate");
      expect(response.status).toBe(403);
      expect(challenge).toContain('error="insufficient_scope"');
      expect(challenge).toContain(scope);
      expect(captureMcpToolFinished.mock.calls).toEqual([[name, "insufficient_scope"]]);
      expect(challenge).toContain("resource_metadata=");
      for (const service of Object.values(operations)) {
        for (const operation of Object.values(service)) {
          if (typeof operation === "function") {
            expect(operation).not.toHaveBeenCalled();
          }
        }
      }
    },
  );
  it("challenges a TanStack client before reading private assignments without the reviewer scope", async () => {
    const operations = testOperations();
    const client = await connect(operations, ["workspace:read"]);
    try {
      await expect(client.callTool("list_my_reviews", {})).rejects.toThrow(
        /403|insufficient.scope/i,
      );
      expect(operations.reviewer.listPage).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
  it("does not allow deletion through the ordinary edit tool", async () => {
    const operations = testOperations();
    const client = await connect(operations);
    try {
      expect(
        (
          await client.callTool("edit_application", {
            workspaceSlug: "alder",
            applicationId: id,
            expectedIntakeRevision: 4,
            change: { action: "delete" },
          })
        ).isError,
      ).toBe(true);
      expect(operations.applications.editApplication).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
  it("publishes contact results without internal organization identifiers or page IDs", async () => {
    const operations = testOperations();
    vi.mocked(operations.contacts.changeContact).mockResolvedValue({
      status: "ok",
      contact: {
        id: contactId,
        publicId: "c7m2p9x4n6rt",
        organizationId: "private",
        name: "Sam",
        email: "",
        affiliation: "",
        archived: true,
        revision: 3,
      },
    });
    const client = await connect(operations);
    try {
      const result = await client.callTool("archive_contact", {
        workspaceSlug: "alder",
        contactId,
        expectedContactRevision: 2,
      });
      expect(result.structuredContent).toEqual({
        status: "ok",
        contact: {
          contactId,
          contactRevision: 3,
          name: "Sam",
          email: "",
          affiliation: "",
          archived: true,
        },
      });
      expect(JSON.stringify(result)).not.toContain("private");
      // Guards against adding the contact page's public ID to the MCP output mapping.
      expect(JSON.stringify(result)).not.toContain("c7m2p9x4n6rt");
    } finally {
      await client.close();
    }
  });
  it("returns a business conflict as the tool's structured result", async () => {
    const operations = testOperations();
    vi.mocked(operations.rounds.editRound).mockResolvedValueOnce({ status: "conflict" });
    const captureMcpToolFinished = vi.fn(() => {
      throw new Error("Analytics unavailable");
    });
    const client = await connect({ ...operations, captureMcpToolFinished });
    try {
      const result = await client.callTool("edit_funding_round", {
        workspaceSlug: "alder",
        roundId: id,
        expectedPreparationRevision: 0,
        change: { section: "budget", amount: "100.50", reason: "Revised envelope" },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({ status: "conflict" });
      expect(captureMcpToolFinished.mock.calls).toEqual([["edit_funding_round", "conflict"]]);
    } finally {
      await client.close();
    }
  });
  it.each([
    { status: "ok" as const, rounds: [], nextCursor: null },
    { status: "not_found" as const },
    { status: "forbidden" as const },
  ])("retains round listing outcome $status", async (outcome) => {
    const operations = testOperations();
    vi.mocked(operations.grantmaking.listRoundSummaries).mockResolvedValue(outcome);
    const client = await connect(operations);
    try {
      expect(
        (await client.callTool("list_funding_rounds", { workspaceSlug: "alder" }))
          .structuredContent,
      ).toEqual(outcome.status === "ok" ? { status: "ok", rounds: [], nextPage: null } : outcome);
    } finally {
      await client.close();
    }
  });
  it("lists workspace activity with record links and people, passing its filters and cursor", async () => {
    const operations = testOperations();
    const entry = {
      id: "00000000-0000-4000-a000-000000000009",
      recordedAt: "2027-01-20T12:00:00.000Z",
      reason: null,
      actor: null,
      provenance: { interface: "mcp" as const, clientId: "grant-assistant" },
      action: "round.budget_changed",
      subject: {
        type: "round",
        id,
        revision: 1,
        name: "Local Connections",
        roundId: id,
        applicationId: null,
      },
    };
    vi.mocked(operations.grantmaking.listWorkspaceActivity).mockResolvedValue({
      status: "ok",
      entries: [
        { ...entry, record: { kind: "round", id, title: "Local Connections" } },
        { ...entry, action: "application.deleted", record: null },
        {
          ...entry,
          action: "assessment.recorded",
          record: { kind: "application", id: "b8q3w5j7c2df", title: "Workshop Saturdays" },
        },
      ],
      people: [{ id: "private-person", name: "Private Person" }],
      nextCursor: "cursor",
    });
    const client = await connect(operations);
    try {
      const result = await client.callTool("list_workspace_activity", {
        workspaceSlug: "alder",
        roundId: id,
        personId: "dana",
        after: "previous",
        limit: 3,
      });

      expect(operations.grantmaking.listWorkspaceActivity).toHaveBeenCalledWith(actor, {
        workspaceSlug: "alder",
        roundId: id,
        personId: "dana",
        after: "previous",
        limit: 3,
      });
      expect(result.structuredContent).toEqual({
        status: "ok",
        entries: [
          {
            ...entry,
            record: {
              kind: "round",
              id,
              title: "Local Connections",
              url: `http://localhost:3000/app/alder/rounds/${id}`,
            },
          },
          { ...entry, action: "application.deleted", record: null },
          {
            ...entry,
            action: "assessment.recorded",
            record: {
              kind: "application",
              id: "b8q3w5j7c2df",
              title: "Workshop Saturdays",
              url: "http://localhost:3000/app/alder/applications/b8q3w5j7c2df",
            },
          },
        ],
        people: [{ id: "private-person", name: "Private Person" }],
        nextPage: {
          workspaceSlug: "alder",
          roundId: id,
          personId: "dana",
          after: "cursor",
          limit: 3,
        },
      });
    } finally {
      await client.close();
    }
  });
  it.each([{ personId: "" }, { roundId: "not-an-id" }, { after: "***" }])(
    "rejects activity filter %j before reading activity",
    async (filter) => {
      const operations = testOperations();
      const client = await connect(operations);
      try {
        expect(
          (await client.callTool("list_workspace_activity", { workspaceSlug: "alder", ...filter }))
            .isError,
        ).toBe(true);
        expect(operations.grantmaking.listWorkspaceActivity).not.toHaveBeenCalled();
      } finally {
        await client.close();
      }
    },
  );
  it.each([
    { status: "not_found" as const },
    { status: "forbidden" as const },
    { status: "invalid" as const },
  ])("retains activity outcome $status", async (outcome) => {
    const operations = testOperations();
    vi.mocked(operations.grantmaking.listWorkspaceActivity).mockResolvedValue(outcome);
    const client = await connect(operations);
    try {
      expect(
        (await client.callTool("list_workspace_activity", { workspaceSlug: "alder" }))
          .structuredContent,
      ).toEqual(outcome);
    } finally {
      await client.close();
    }
  });
  it("searches a workspace and returns each group's results with its total", async () => {
    const operations = testOperations();
    const found = {
      status: "ok" as const,
      rounds: {
        total: 1,
        results: [
          { id, title: "Harbour fund", meetingDate: "2027-06-15", matchQuality: "prefix" as const },
        ],
      },
      applications: {
        total: 43,
        results: [
          {
            id: "b8q3w5j7c2df",
            title: "Boat repairs",
            applicant: "Trust for the Harbour",
            roundId: id,
            roundTitle: "Harbour fund",
            intakeStatus: "in_preparation" as const,
            withdrawn: true,
            matchQuality: "contains" as const,
          },
        ],
      },
    };
    vi.mocked(operations.grantmaking.searchWorkspace).mockResolvedValue(found);
    const client = await connect(operations);
    try {
      const result = await client.callTool("search_workspace", {
        workspaceSlug: "alder",
        query: "harbour trust",
      });

      expect(operations.grantmaking.searchWorkspace).toHaveBeenCalledWith(actor, {
        workspaceSlug: "alder",
        query: "harbour trust",
      });
      expect(result.structuredContent).toEqual(found);
    } finally {
      await client.close();
    }
  });
  it.each([
    { query: "x".repeat(201) },
    { query: 5 },
    { query: "harbour", limit: 100 },
    { workspaceSlug: "Not A Slug", query: "harbour" },
  ])("rejects search input %j before searching", async (input) => {
    const operations = testOperations();
    const client = await connect(operations);
    try {
      const result = await client.callTool("search_workspace", {
        workspaceSlug: "alder",
        ...input,
      });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("xxxxxxxxxx");
      expect(operations.grantmaking.searchWorkspace).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
  it.each([{ status: "not_found" as const }, { status: "forbidden" as const }])(
    "retains search outcome $status",
    async (outcome) => {
      const operations = testOperations();
      vi.mocked(operations.grantmaking.searchWorkspace).mockResolvedValue(outcome);
      const client = await connect(operations);
      try {
        expect(
          (await client.callTool("search_workspace", { workspaceSlug: "alder", query: "harbour" }))
            .structuredContent,
        ).toEqual(outcome);
      } finally {
        await client.close();
      }
    },
  );
  it("does not log the typed query when a search fails", async () => {
    const operations = testOperations();
    vi.mocked(operations.grantmaking.searchWorkspace).mockRejectedValue(
      new Error("query failed: confidential applicant"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = await connect(operations);
    try {
      const result = await client.callTool("search_workspace", {
        workspaceSlug: "alder",
        query: "confidential applicant",
      });

      expect(result.structuredContent).toMatchObject({ status: "unavailable" });
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain("confidential");
    } finally {
      await client.close();
      log.mockRestore();
    }
  });
  it("publishes only contracted fields in identical text and structured results", async () => {
    const operations = testOperations();
    const source = { ...round, private: "private detail" };
    vi.mocked(operations.grantmaking.readRound).mockResolvedValue({ status: "ok", round: source });
    const client = await connect(operations);
    try {
      const result = await client.callTool("get_funding_round", {
        workspaceSlug: "alder",
        roundId: id,
      });
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([
        { type: "text", text: JSON.stringify(result.structuredContent) },
      ]);
      expect(JSON.stringify(result)).not.toContain("private detail");
    } finally {
      await client.close();
    }
  });
  it.each([
    { name: "missing ID", fields: { publicId: undefined } },
    { name: "invalid ID", fields: { publicId: "private detail" } },
    { name: "unencoded bigint", fields: { publicId: 1n } },
    { name: "missing status", fields: { status: undefined } },
    { name: "unknown status", fields: { status: "private detail" } },
    { name: "incomplete error", fields: { status: "invalid" } },
  ])("contains $name and records a safe diagnostic", async ({ fields }) => {
    const operations = testOperations();
    vi.mocked(operations.rounds.createRound).mockResolvedValue(
      Object.assign({ status: "ok" as const, publicId: id }, fields),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = await connect(operations);
    try {
      const result = await client.callTool("create_funding_round", {
        workspaceSlug: "alder",
        requestId: "00000000-0000-4000-a000-000000000001",
        title: "New round",
      });
      const diagnostic = z
        .object({ status: z.literal("unavailable"), diagnosticId: z.uuid() })
        .parse(result.structuredContent);
      expect(result.isError).toBe(true);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "[merit:error]",
        JSON.stringify({
          surface: "server",
          operation: "tool.create_funding_round.response",
          errorType: "Error",
          tags: { diagnosticId: diagnostic.diagnosticId },
        }),
      );
      expect(JSON.stringify([result, log.mock.calls])).not.toContain("private detail");
    } finally {
      log.mockRestore();
      await client.close();
    }
  });
});
