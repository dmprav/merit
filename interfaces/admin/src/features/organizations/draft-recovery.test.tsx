import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";

import { deferDraftRestoration, seedDraftStorage, readDraftStorage } from "@merit/drafts/testing";

import { createOrganization, inviteAdministrator } from "./data/server/organizations.functions";
import { OrganizationDetails, OrganizationList } from "./screens";
import { Wrapper, organization } from "./tests/setup";

vi.mock("./data/server/organizations.functions");

const list = <OrganizationList result={{ status: "ok", value: [] }} />;
const details = <OrganizationDetails result={{ status: "ok", value: organization }} />;
const creation = {
  requestId: "216abde3-6f9c-4e3c-a2ed-69a885d05ba0",
  name: "Recovered Foundation",
  slug: "recovered",
  email: "owner@example.test",
};

const scope = "operator-recovery";
const edits = {
  "org-1": { name: "Recovered name", email: "recovered@example.test" },
};
let recovery: ReturnType<typeof deferDraftRestoration>;

beforeEach(async () => {
  await seedDraftStorage(scope, "admin-creation", { new: creation });
  await seedDraftStorage(scope, "admin-edits", edits);
  recovery = deferDraftRestoration("admin-creation", "admin-edits");
});

afterEach(() => recovery.restore());

it("renders the list immediately and waits only for creation before restoring its retry identity", async () => {
  const user = userEvent.setup();
  vi.mocked(createOrganization).mockResolvedValue({ status: "unavailable" });
  render(<Wrapper scope={scope}>{list}</Wrapper>);
  expect(screen.getByRole("heading", { name: "Organizations" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  const dialog = screen.getByRole("dialog", { name: "Create organization" });
  expect(within(dialog).getByText("Preparing editor…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Close dialog" })).toBeEnabled();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(await readDraftStorage(scope, "admin-creation")).toEqual({ new: creation });

  await act(() => recovery.resume("admin-creation"));
  expect(await screen.findByRole("textbox", { name: "Organization name" })).toHaveValue(
    creation.name,
  );
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  expect(createOrganization).toHaveBeenCalledWith({ data: creation });
});

it("does not reopen creation after closing its wait", async () => {
  const user = userEvent.setup();
  render(<Wrapper scope={scope}>{list}</Wrapper>);
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await act(() => recovery.resume("admin-creation"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(await readDraftStorage(scope, "admin-creation")).toEqual({ new: creation });
  await user.click(await screen.findByRole("button", { name: "Resume organization" }));
  expect(await screen.findByRole("textbox", { name: "Organization name" })).toHaveValue(
    creation.name,
  );
});

it.each([
  { action: "Edit name", field: "Organization name", value: "Recovered name" },
  { action: "Change recipient", field: "Owner email", value: "recovered@example.test" },
])(
  "keeps details usable while $action waits and recovers without waiting for creation",
  async ({ action, field, value }) => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(<Wrapper scope={scope}>{details}</Wrapper>);
    expect(screen.getByRole("heading", { name: organization.name })).toBeVisible();
    expect(screen.getByRole("button", { name: "Resend invitation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke invitation" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Copy address" }));
    expect(copy).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: action }));
    expect(screen.getByRole("heading", { name: action })).toBeVisible();
    expect(screen.getByText("Preparing editor…")).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(await readDraftStorage(scope, "admin-edits")).toEqual(edits);

    await act(() => recovery.resume("admin-edits"));
    expect(await screen.findByRole("textbox", { name: field })).toHaveValue(value);
    expect(inviteAdministrator).not.toHaveBeenCalled();
  },
);

it.each(["Edit name", "Change recipient"])(
  "closes %s during recovery without clearing or reopening it",
  async (action) => {
    const user = userEvent.setup();
    render(<Wrapper scope={scope}>{details}</Wrapper>);
    await user.click(screen.getByRole("button", { name: action }));
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await act(() => recovery.resume("admin-edits"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByText("Preparing editor…")).not.toBeInTheDocument();
    expect(await readDraftStorage(scope, "admin-edits")).toEqual(edits);
    expect(await screen.findByRole("button", { name: "Resume name" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Resume invitation" })).toBeVisible();
  },
);

it("warns when unsaved organization details depend on memory after restoration fails", async () => {
  const user = userEvent.setup();
  render(<Wrapper scope={scope}>{list}</Wrapper>);
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  await act(async () => recovery.fail("admin-creation"));
  const warning = /Draft recovery is unavailable in this browser/;
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: "Organization name" }), "Memory draft");
  expect(await screen.findByText(warning)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Resume organization" }));
  expect(screen.getByRole("textbox", { name: "Organization name" })).toHaveValue("Memory draft");
});

it("removes the empty recovery record after its last organization field is discarded", async () => {
  const user = userEvent.setup();
  render(<Wrapper scope={scope}>{details}</Wrapper>);
  await act(() => recovery.resume("admin-edits"));
  await user.click(await screen.findByRole("button", { name: "Resume name" }));
  await user.keyboard("{Escape}");
  await waitFor(async () =>
    expect(await readDraftStorage(scope, "admin-edits")).toEqual({
      "org-1": { email: edits["org-1"].email },
    }),
  );
  await user.click(screen.getByRole("button", { name: "Resume invitation" }));
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  await waitFor(async () => expect(await readDraftStorage(scope, "admin-edits")).toEqual({}));
});
