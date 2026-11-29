import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assert, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { Toasts } from "@merit/ui/toast";

import type { CreationTransport } from "../../contracts/creation";
import { createCreationData } from "../../data/creation/workspace-data";
import { GrantmakingMessagesProvider } from "../../messages";
import { GrantmakingDrafts } from "../drafts";
import { CreateAction } from "./creation-composer";

const setup = (application = false) => {
  const client = createQueryClient();
  const created = { status: "ok", publicId: "k7m2p9x4n6rt" } as const;
  const createRound = vi.fn<CreationTransport["createRound"]>().mockResolvedValue(created);
  const createApplication = vi
    .fn<CreationTransport["createApplication"]>()
    .mockResolvedValue(created);
  const open = vi.fn().mockResolvedValue(undefined);
  const data = createCreationData(
    client,
    application
      ? {
          kind: "application",
          workspaceSlug: "alder",
          roundPublicId: "r7m2p9x4n6rt",
          roundTitle: "Community grants",
        }
      : { kind: "round", workspaceSlug: "alder", workspaceName: "Alder Foundation" },
    {
      createRound,
      createApplication,
      grantWorkScope: ["creation"],
      open,
    },
  );
  render(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts>
          <CreateAction data={data} />
        </GrantmakingDrafts>
        <Toasts />
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), createRound, createApplication, open };
};

it("validates and retains all round fields on close, then retries the same creation and opens the round", async () => {
  const { user, createRound, open } = setup();
  createRound
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", publicId: "k7m2p9x4n6rt" });
  await user.click(screen.getByRole("button", { name: "Create funding round" }));
  let dialog = within(screen.getByRole("dialog"));
  await user.keyboard("{Control>}{Enter}{/Control}");

  expect(createRound).not.toHaveBeenCalled();
  expect(dialog.getByRole("textbox", { name: "Round name" })).toHaveFocus();

  await user.click(dialog.getByRole("textbox", { name: "Round name" }));
  await user.paste("New connections");
  await user.click(dialog.getByRole("textbox", { name: "Purpose" }));
  await user.paste("Bring neighbours together.");
  await user.type(screen.getByRole("textbox", { name: "Budget" }), "25000");
  await user.keyboard("{Escape}");

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  await user.click(screen.getByRole("button", { name: "Resume funding round" }));
  dialog = within(screen.getByRole("dialog"));

  await waitFor(() => expect(dialog.getByRole("textbox", { name: "Round name" })).toHaveFocus());
  expect(dialog.getByRole("textbox", { name: "Purpose" })).toHaveValue(
    "Bring neighbours together.",
  );

  await user.keyboard("{Control>}{Enter}{/Control}");

  expect(await dialog.findByRole("alert")).toHaveTextContent("Your draft is still here");

  await user.keyboard("{Meta>}{Enter}{/Meta}");

  await waitFor(() =>
    expect(open).toHaveBeenCalledWith({
      title: "New connections",
      publicId: "k7m2p9x4n6rt",
    }),
  );
  expect(createRound).toHaveBeenCalledTimes(2);
  expect(createRound.mock.calls[0]?.[0]).toEqual(createRound.mock.calls[1]?.[0]);
  expect(createRound.mock.calls[1]?.[0]).toMatchObject({
    title: "New connections",
    purpose: "Bring neighbours together.",
    budget: "25000.00",
    meetingDate: null,
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("retains an unfinished committee date and selects a calendar date without submitting creation", async () => {
  const { user, createRound } = setup();
  await user.click(screen.getByRole("button", { name: "Create funding round" }));
  await user.click(screen.getByRole("textbox", { name: "Round name" }));
  await user.paste("New connections");
  await user.type(screen.getByRole("textbox", { name: "Committee date" }), "2027-02-");
  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Close" }));
  await user.click(screen.getByRole("button", { name: "Resume funding round" }));
  const date = screen.getByRole("textbox", { name: "Committee date" });

  expect(date).toHaveValue("2027-02-");

  await user.click(screen.getByRole("button", { name: "Create funding round" }));

  expect(createRound).not.toHaveBeenCalled();
  await waitFor(() => expect(date).toHaveFocus());
  expect(date).toHaveAccessibleDescription(
    "Enter a valid date in YYYY-MM-DD format, within 10 years of the current year.",
  );

  await user.clear(date);
  await user.type(date, "2027-01-21");
  const trigger = screen.getByRole("button", { name: "Choose date for Committee date" });
  await user.click(trigger);
  await user.keyboard("{Escape}");

  expect(screen.getByRole("form", { name: "Create funding round" })).toBeVisible();
  await waitFor(() => expect(trigger).toHaveFocus());

  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Friday, 22 January 2027" }));

  expect(date).toHaveValue("2027-01-22");
  expect(createRound).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Create funding round" }));

  const expectedDate: unknown = expect.objectContaining({ meetingDate: "2027-01-22" });
  await waitFor(() => expect(createRound).toHaveBeenCalledExactlyOnceWith(expectedDate));
});

it("opens the saved application and clears the draft for the next creation", async () => {
  const { user, createApplication, open } = setup(true);
  await user.click(screen.getByRole("button", { name: "Add application" }));
  let dialog = within(screen.getByRole("dialog"));

  expect(dialog.getByText("Round: Community grants")).toBeVisible();

  await user.click(dialog.getByRole("textbox", { name: "Project title" }));
  await user.paste("Community meals");
  await user.tab();

  expect(screen.getByRole("textbox", { name: "Applicant" })).toHaveFocus();

  await user.click(screen.getByRole("textbox", { name: "Applicant" }));
  await user.paste("Neighbourhood Kitchen");
  await user.tab();

  expect(screen.getByRole("textbox", { name: "Requested amount" })).toHaveFocus();

  const amount = screen.getByRole("textbox", { name: "Requested amount" });

  expect(dialog.getByText("€", { exact: true })).not.toBeVisible();

  await user.type(amount, "0");

  expect(dialog.getByText("€", { exact: true })).toBeVisible();
  expect(amount).toHaveFocus();

  await user.clear(amount);

  expect(dialog.getByText("€", { exact: true })).not.toBeVisible();
  expect(amount).toHaveFocus();

  await user.type(amount, "0");
  await user.tab();

  expect(screen.getByRole("textbox", { name: "Submitted material" })).toHaveFocus();

  await user.keyboard("Weekly meals.");
  await user.click(dialog.getByRole("button", { name: "Add application" }));

  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Add application" }));
  dialog = within(screen.getByRole("dialog"));

  expect(dialog.getByRole("textbox", { name: "Project title" })).toHaveValue("");
  expect(dialog.getByRole("textbox", { name: "Submitted material" })).toHaveValue("");
  expect(dialog.getByText("Submitted material", { exact: true })).toBeVisible();
  expect(dialog.queryByRole("button", { name: "Add another" })).not.toBeInTheDocument();
  const generatedQuestionId: unknown = expect.stringMatching(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(createApplication.mock.calls[0]?.[0]).toMatchObject({
    publicId: "r7m2p9x4n6rt",
    applicant: "Neighbourhood Kitchen",
    requested: "0.00",
    answers: [
      {
        questionId: generatedQuestionId,
        question: "Submitted material",
        response: "Weekly meals.",
      },
    ],
  });

  await user.click(dialog.getByRole("textbox", { name: "Project title" }));
  await user.paste("Second application");
  await user.click(dialog.getByRole("button", { name: "Add application" }));

  await waitFor(() => expect(createApplication).toHaveBeenCalledTimes(2));
  expect(open).toHaveBeenCalledWith({
    title: "Second application",
    publicId: "k7m2p9x4n6rt",
  });
  expect(createApplication.mock.calls[1]?.[0].requestId).not.toBe(
    createApplication.mock.calls[0]?.[0].requestId,
  );
});

it("rejects a negative sign in the requested amount as it is typed and shows the precision status", async () => {
  const { user, createApplication } = setup(true);
  await user.click(screen.getByRole("button", { name: "Add application" }));
  const amount = screen.getByRole("textbox", { name: "Requested amount" });
  await user.type(amount, "-");

  expect(amount).toHaveValue("");
  expect(screen.getByRole("status")).toHaveTextContent(
    "Enter no more than two decimal places. The amount was not changed.",
  );

  await user.type(amount, "1");
  await user.type(screen.getByRole("textbox", { name: "Project title" }), "Draft");
  await user.keyboard("{Control>}{Enter}{/Control}");

  const requested: unknown = expect.objectContaining({ requested: "1.00" });
  await waitFor(() => expect(createApplication).toHaveBeenCalledExactlyOnceWith(requested));
});

it("discards an application draft explicitly so the next creation starts empty", async () => {
  const { user, createApplication } = setup(true);
  await user.click(screen.getByRole("button", { name: "Add application" }));
  await user.type(screen.getByRole("textbox", { name: "Project title" }), "Draft");
  await user.type(screen.getByRole("textbox", { name: "Requested amount" }), "1200");

  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  await user.click(screen.getByRole("button", { name: "Add application" }));

  expect(screen.getByRole("textbox", { name: "Project title" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Requested amount" })).toHaveValue("");
  expect(createApplication).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps creation open and prevents repeat submission while saving (application: %s)",
  async (application) => {
    let complete: () => void = () => assert.fail("Creation has not started");

    const pending = new Promise<{ status: "ok"; publicId: string }>((resolve) => {
      complete = () => resolve({ status: "ok", publicId: "k7m2p9x4n6rt" });
    });
    const { user, createRound, createApplication, open } = setup(application);
    const create = application ? createApplication : createRound;
    create.mockReturnValueOnce(pending);
    const createLabel = application ? "Add application" : "Create funding round";
    const fieldLabel = application ? "Project title" : "Round name";
    await user.click(screen.getByRole("button", { name: createLabel }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("textbox", { name: fieldLabel }));
    await user.paste("Pending creation");
    await user.click(dialog.getByRole("button", { name: createLabel }));

    expect(dialog.getByRole("button", { name: "Creating…" })).toBeDisabled();
    for (const close of dialog.getAllByRole("button", { name: "Close" })) {
      expect(close).toBeDisabled();
    }
    expect(dialog.getByRole("button", { name: "Discard draft" })).toBeDisabled();
    await user.keyboard("{Escape}{Control>}{Enter}{/Control}");
    expect(dialog.getByRole("textbox", { name: fieldLabel })).toHaveValue("Pending creation");
    expect(create).toHaveBeenCalledTimes(1);

    complete();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(open).toHaveBeenCalledTimes(1);
  },
);

it("retries failed application creation with the keyboard without duplicating the request", async () => {
  const { user, createApplication, open } = setup(true);
  createApplication.mockResolvedValueOnce({ status: "unavailable" });
  await user.click(screen.getByRole("button", { name: "Add application" }));
  await user.click(screen.getByRole("textbox", { name: "Project title" }));
  await user.paste("Community meals");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Add application" }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent("Your draft is still here");

  await user.keyboard("{Control>}{Enter}{/Control}");

  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(createApplication).toHaveBeenCalledTimes(2);
  expect(createApplication.mock.calls[0]?.[0]).toEqual(createApplication.mock.calls[1]?.[0]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("opens the saved record again after navigation fails without repeating creation", async () => {
  const { user, createRound, open } = setup();
  open.mockRejectedValueOnce(new Error("Offline"));
  await user.click(screen.getByRole("button", { name: "Create funding round" }));
  await user.click(screen.getByRole("textbox", { name: "Round name" }));
  await user.paste("Saved round");
  await user.keyboard("{Enter}");

  const toast = await screen.findByRole("alertdialog", {
    name: "Created “Saved round”, but it could not be opened.",
  });
  await user.click(within(toast).getByRole("button", { name: "Open round" }));
  await waitFor(() => expect(toast).not.toBeInTheDocument());
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenNthCalledWith(2, { title: "Saved round", publicId: "k7m2p9x4n6rt" });
  expect(createRound).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole("button", { name: "Create funding round" }));

  expect(screen.getByRole("textbox", { name: "Round name" })).toHaveValue("");
});
