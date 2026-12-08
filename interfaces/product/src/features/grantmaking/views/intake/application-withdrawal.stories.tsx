import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, mocked, waitFor, within } from "storybook/test";

import { editApplication } from "../../data/server/intake/intake.functions";
import {
  ApplicationManagementPreview,
  configureIntake,
} from "../../testing/application-intake.story-fixtures";

const meta = {
  title: "Features/Applications/Withdraw and reinstate",
  tags: ["!autodocs"],
  component: ApplicationManagementPreview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  beforeEach: ({ args }) => configureIntake(args.state),
} satisfies Meta<typeof ApplicationManagementPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

const openWithdrawal = async ({
  canvas,
  canvasElement,
  userEvent,
}: Parameters<NonNullable<Story["play"]>>[0]) => {
  await userEvent.click(await canvas.findByRole("button", { name: "Application actions" }));
  await userEvent.click(
    within(canvasElement.ownerDocument.body).getByRole("menuitem", {
      name: "Withdraw application",
    }),
  );
  const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
};

export const ConfirmWithdraw: Story = {
  args: { state: "awaiting-reviews" },
  play: async (context) => {
    const dialog = await openWithdrawal(context);

    await waitFor(async () => expect(dialog.getByText(/outstanding review request/)).toBeVisible());
    await expect(dialog.getByRole("textbox", { name: /Withdrawal date/ })).toBeVisible();
  },
};
export const ConfirmWithdrawWithoutRequests: Story = {
  args: { state: "complete" },
  play: async (context) => {
    const dialog = await openWithdrawal(context);

    await expect(dialog.queryByText(/outstanding review request/)).not.toBeInTheDocument();
  },
};
export const WithdrawReasonRequired: Story = {
  args: { state: "ready" },
  play: async (context) => {
    const dialog = await openWithdrawal(context);
    await context.userEvent.click(dialog.getByRole("button", { name: "Withdraw application" }));

    await expect(dialog.getByText("Enter the reason for withdrawing.")).toBeVisible();
  },
};
export const WithdrawFailure: Story = {
  args: { state: "ready" },
  beforeEach: () => {
    mocked(editApplication).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async (context) => {
    const dialog = await openWithdrawal(context);
    await context.userEvent.type(dialog.getByRole("textbox", { name: /Reason/ }), "Stepped back.");
    await context.userEvent.click(dialog.getByRole("button", { name: "Withdraw application" }));

    await waitFor(async () => expect(await dialog.findByRole("alert")).toBeVisible());
  },
};
export const WithdrawConflict: Story = {
  args: { state: "ready" },
  beforeEach: () => {
    const edit = mocked(editApplication).getMockImplementation()!;
    mocked(editApplication).mockImplementationOnce(async (input) => {
      await edit({
        ...input,
        data: {
          ...input.data,
          change: { action: "details", summary: "Updated by another manager." },
        },
      });
      return { status: "conflict" };
    });
  },
  play: async (context) => {
    const dialog = await openWithdrawal(context);
    const date = dialog.getByRole("textbox", { name: /Withdrawal date/ });
    const reason = dialog.getByRole("textbox", { name: /Reason/ });
    const { userEvent } = context;
    await userEvent.clear(date);
    await userEvent.type(date, "2026-02-11");
    await userEvent.type(reason, "Stepped back.");
    await userEvent.click(dialog.getByRole("button", { name: "Withdraw application" }));

    await expect(await dialog.findByRole("alert")).toBeVisible();
    await userEvent.click(await dialog.findByRole("button", { name: "Refresh" }));

    const confirm = await dialog.findByRole("button", { name: "Withdraw application" });
    await expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    await expect(date).toHaveValue("2026-02-11");
    await expect(reason).toHaveValue("Stepped back.");
    await expect(mocked(editApplication)).toHaveBeenCalledTimes(1);
    await userEvent.click(confirm);
    await expect(
      await context.canvas.findByRole("button", { name: "Reinstate application" }),
    ).toBeVisible();
  },
};
export const Withdrawn: Story = {
  args: { state: "withdrawn" },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("button", { name: "Reinstate application" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Edit summary" })).not.toBeInTheDocument();
  },
};
export const ConfirmReinstate: Story = {
  args: { state: "withdrawn" },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Reinstate application" }));

    await expect(within(canvasElement.ownerDocument.body).getByRole("dialog")).toHaveTextContent(
      /Review requests closed by the withdrawal stay closed/,
    );
  },
};
