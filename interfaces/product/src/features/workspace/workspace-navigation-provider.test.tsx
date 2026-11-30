import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { readDraftStorage, seedDraftStorage } from "@merit/drafts/testing";
import { createQueryClient } from "@merit/query";

import { workspacesOptions } from "./data/queries";
import type { readWorkspaces } from "./data/server/organization.functions";
import { WorkspaceNavigationProvider } from "./workspace-navigation-provider";

type Discovery = Extract<Awaited<ReturnType<typeof readWorkspaces>>, { status: "ok" }>;

it("drops other accounts' local drafts when discovery identifies this person", async () => {
  await seedDraftStorage("other-person", "contacts", { note: { text: "secret" } });
  await seedDraftStorage("person", "contacts", { note: { text: "mine" } });
  await seedDraftStorage("person:demo:workshop", "contacts", { note: { text: "demo" } });
  const client = createQueryClient();
  const discovery: Discovery = {
    status: "ok",
    value: [],
    draftScope: "person",
    canAdminister: false,
  };
  client.setQueryData(workspacesOptions().queryKey, discovery);

  render(
    <QueryClientProvider client={client}>
      <WorkspaceNavigationProvider>
        <p>Shell</p>
      </WorkspaceNavigationProvider>
    </QueryClientProvider>,
  );

  await waitFor(async () => {
    expect(await readDraftStorage("other-person", "contacts")).toEqual({});
  });
  expect(await readDraftStorage("person", "contacts")).toEqual({ note: { text: "mine" } });
  expect(await readDraftStorage("person:demo:workshop", "contacts")).toEqual({
    note: { text: "demo" },
  });
});
