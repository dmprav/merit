import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";

import { ComposerPreview } from "../../testing/creation-preview";

const meta = {
  title: "Features/Applications/Create",
  tags: ["!autodocs"],
  component: ComposerPreview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: { application: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add application" }));
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByRole("dialog", { name: "Add application" }),
      ).toBeVisible(),
    );
  },
} satisfies Meta<typeof ComposerPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const LongRoundName: Story = {
  args: {
    roundTitle:
      "Community partnerships for accessible neighbourhood spaces and year-round activities",
  },
};

/** The workspace Applications page: Round is the dialog's first field and starts empty. */
export const WorkspaceRoundEmpty: Story = { args: { workspace: true } };

export const WorkspaceRoundDefaulted: Story = {
  args: { workspace: true, defaultRoundId: "k7m2p9x4n6rt" },
};

export const WorkspaceRoundRequired: Story = {
  args: { workspace: true },
  play: async (context) => {
    await meta.play(context);
    await context.userEvent.type(
      within(context.canvasElement.ownerDocument.body).getByRole("textbox", {
        name: /Project title/,
      }),
      "Community meals",
    );
    await context.userEvent.click(
      within(context.canvasElement.ownerDocument.body)
        .getAllByRole("button", { name: "Add application" })
        .at(-1)!,
    );
  },
};

export const WorkspaceRoundLockedByPdfs: Story = {
  args: { workspace: true, defaultRoundId: "k7m2p9x4n6rt" },
  play: async (context) => {
    await meta.play(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await context.userEvent.click(body.getByRole("button", { name: "Choose a sample PDF" }));
    await context.userEvent.click(await body.findByRole("menuitem", { name: "Sample budget" }));
    await body.findByText("budget.pdf");
  },
};
