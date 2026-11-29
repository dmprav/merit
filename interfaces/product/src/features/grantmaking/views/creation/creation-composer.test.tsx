import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { CreateAction } from "@merit/grantmaking-web/creation";
import { GrantmakingDrafts } from "@merit/grantmaking-web/drafts";
import { createQueryClient } from "@merit/query";
import { Toasts } from "@merit/ui/toast";

import { WebMessagesProvider } from "../../../../app/messages";
import { grantWorkQueryKey } from "../../../../shared/grant-work-query-key";
import { workspaceCreationData } from "../../data/creation/workspace-data";
import { createRound, createApplication } from "../../data/server/creation/creation.functions";

vi.mock("../../data/server/creation/creation.functions", () => ({
  createRound: vi.fn(),
  createApplication: vi.fn(),
}));
afterEach(() => vi.useRealTimers());

it.each([false, true])(
  "recovers a created record that could not open or refresh without losing the next draft (application: %s)",
  async (application) => {
    // Faking only timeouts leaves draft storage and pointer events on their own queues.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const navigate = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue(undefined);
    const client = createQueryClient();
    const read = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockRejectedValueOnce(new Error("Offline"))
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue(["Saved record"]);

    const List = () => {
      const { data } = useQuery({
        queryKey: [...grantWorkQueryKey("alder"), "list"],
        queryFn: read,
        initialData: [],
        staleTime: Infinity,
        retry: false,
      });
      return (
        <ul aria-label="Saved records">
          {data.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      );
    };

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const create = vi.mocked(application ? createApplication : createRound);
    create.mockReset().mockResolvedValue({ status: "ok", publicId: "k7m2p9x4n6rt" });
    render(
      <QueryClientProvider client={client}>
        <List />
        <WebMessagesProvider>
          <GrantmakingDrafts>
            <CreateAction
              data={workspaceCreationData(
                client,
                application
                  ? {
                      kind: "application",
                      workspaceSlug: "alder",
                      roundPublicId: "r7m2p9x4n6rt",
                      roundTitle: "Community grants",
                    }
                  : { kind: "round", workspaceSlug: "alder", workspaceName: "Alder Foundation" },
                navigate,
              )}
            />
          </GrantmakingDrafts>
          <Toasts />
        </WebMessagesProvider>
      </QueryClientProvider>,
    );
    const createLabel = application ? "Add application" : "Create funding round";
    const fieldLabel = application ? "Project title" : "Round name";
    const openLabel = application ? "Open application" : "Open round";
    await user.click(screen.getByRole("button", { name: createLabel }));
    await user.click(screen.getByRole("textbox", { name: fieldLabel }));
    await user.paste("Saved record");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: createLabel }));

    const opening = await screen.findByRole("alertdialog", {
      name: "Created “Saved record”, but it could not be opened.",
    });
    await vi.advanceTimersByTimeAsync(4000);
    const refreshing = await screen.findByRole("alertdialog", {
      name: "Created, but the latest list could not be loaded.",
    });

    await user.click(screen.getByRole("button", { name: createLabel }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("textbox", { name: fieldLabel })).toHaveValue("");
    await user.click(dialog.getByRole("textbox", { name: fieldLabel }));
    await user.paste("Next draft");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const list = within(screen.getByRole("list", { name: "Saved records" }));
    expect(list.queryByText("Saved record")).not.toBeInTheDocument();
    await user.click(within(refreshing).getByRole("button", { name: "Refresh" }));
    expect(await list.findByText("Saved record")).toBeVisible();
    await waitFor(() => expect(refreshing).not.toBeInTheDocument());

    await user.click(within(opening).getByRole("button", { name: openLabel }));
    await waitFor(() => expect(opening).not.toBeInTheDocument());
    expect(navigate).toHaveBeenLastCalledWith({
      to: application
        ? "/app/$workspaceSlug/applications/$applicationRef"
        : "/app/$workspaceSlug/rounds/$roundRef",
      params: application
        ? { workspaceSlug: "alder", applicationRef: "saved-record-k7m2p9x4n6rt" }
        : { workspaceSlug: "alder", roundRef: "saved-record-k7m2p9x4n6rt" },
    });

    await user.click(
      screen.getByRole("button", {
        name: application ? "Resume application" : "Resume funding round",
      }),
    );
    expect(screen.getByRole("textbox", { name: fieldLabel })).toHaveValue("Next draft");
    const expectedData: unknown = expect.objectContaining({
      workspaceSlug: "alder",
      title: "Saved record",
      ...(application ? { publicId: "r7m2p9x4n6rt" } : {}),
    });
    expect(create).toHaveBeenCalledExactlyOnceWith({ data: expectedData });
    expect(navigate).toHaveBeenCalledTimes(2);
  },
);
