import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";

import { createIntakeData } from "./workspace-data";

it("namespaces intake draftKey by workspaceSlug and application publicId", () => {
  const client = new QueryClient();
  const state = { revision: 0, workingRevision: null, history: [] };
  const source = {
    applicationScope: ["app"],
    grantWorkScope: ["grant"],
    editApplication: vi.fn(),
    selectContact: vi.fn(),
  };

  const alder = createIntakeData(
    client,
    { workspaceSlug: "alder", publicId: "shared-id", state },
    source,
  );
  const birch = createIntakeData(
    client,
    { workspaceSlug: "birch", publicId: "shared-id", state },
    source,
  );

  expect(alder.draftKey).toBe("alder/shared-id");
  expect(birch.draftKey).toBe("birch/shared-id");
  expect(alder.draftKey).not.toBe(birch.draftKey);
});

it("passes the revision check to the transport only when requested", async () => {
  const client = new QueryClient();
  const state = { revision: 0, workingRevision: null, history: [] };
  const address = { workspaceSlug: "alder", publicId: "k7m2p9x4n6rt" };
  const selectContact = vi.fn().mockResolvedValue({ status: "ok", revision: 2 });
  const data = createIntakeData(
    client,
    { ...address, state },
    {
      applicationScope: ["app"],
      grantWorkScope: ["grant"],
      editApplication: vi.fn(),
      selectContact,
    },
  );

  await data.selectContact?.(null, 1);
  expect(selectContact).toHaveBeenLastCalledWith({
    ...address,
    expectedRevision: 1,
    contactId: null,
  });

  await data.selectContact?.(null, 2, { requireCurrentRevision: true });
  expect(selectContact).toHaveBeenLastCalledWith({
    ...address,
    expectedRevision: 2,
    contactId: null,
    requireCurrentRevision: true,
  });
});
