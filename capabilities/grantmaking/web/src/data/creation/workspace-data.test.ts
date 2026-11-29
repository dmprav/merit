import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";

import { createCreationData } from "./workspace-data";

it("namespaces round and application creation draftKeys by kind and workspaceSlug", () => {
  const client = new QueryClient();
  const source = {
    grantWorkScope: ["grant"],
    createRound: vi.fn(),
    createApplication: vi.fn(),
    open: vi.fn(),
  };

  const alderRound = createCreationData(
    client,
    { kind: "round", workspaceSlug: "alder", workspaceName: "Alder" },
    source,
  );
  const birchRound = createCreationData(
    client,
    { kind: "round", workspaceSlug: "birch", workspaceName: "Birch" },
    source,
  );
  const alderApplication = createCreationData(
    client,
    {
      kind: "application",
      workspaceSlug: "alder",
      roundPublicId: "round-1",
      roundTitle: "Round 1",
    },
    source,
  );
  const birchApplication = createCreationData(
    client,
    {
      kind: "application",
      workspaceSlug: "birch",
      roundPublicId: "round-1",
      roundTitle: "Round 1",
    },
    source,
  );

  expect(
    new Set([
      alderRound.draftKey,
      birchRound.draftKey,
      alderApplication.draftKey,
      birchApplication.draftKey,
    ]).size,
  ).toBe(4);
  expect(alderRound.draftKey).toContain("alder");
  expect(alderApplication.draftKey).toContain("alder");
  expect(birchApplication.draftKey).toContain("birch");
});

const draft = {
  requestId: "request-1",
  title: " Community meals ",
  body: "",
  amount: "",
  meetingDate: "",
  applicant: "",
};

it("keys the workspace-level application draft by workspace and creates it in the chosen round", async () => {
  const createApplication = vi.fn().mockResolvedValue({ status: "ok", publicId: "app-1" });
  const source = {
    grantWorkScope: ["grant"],
    createRound: vi.fn(),
    createApplication,
    open: vi.fn(),
  };
  const target = {
    kind: "workspaceApplication" as const,
    workspaceSlug: "alder",
    rounds: [{ id: "round-2", title: "Round 2" }],
    defaultRoundId: null,
  };
  const data = createCreationData(new QueryClient(), target, source);

  expect(data.draftKey).toBe("application:alder");
  expect(
    createCreationData(
      new QueryClient(),
      { kind: "application", workspaceSlug: "alder", roundPublicId: "round-2", roundTitle: "R" },
      source,
    ).draftKey,
  ).not.toBe(data.draftKey);

  await data.create({ ...draft, roundId: "round-2" }, "Material");
  expect(createApplication).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ publicId: "round-2", title: "Community meals" }),
  );

  await expect(data.create(draft, "Material")).resolves.toEqual({
    status: "invalid",
    error: "invalid_round",
  });
  expect(createApplication).toHaveBeenCalledOnce();
});
