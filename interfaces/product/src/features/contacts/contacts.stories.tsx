import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ComponentProps } from "react";
import { expect, within } from "storybook/test";

import { useDirectoryFilters } from "@merit/contacts-web/testing";
import { ApplicationPage, ApplicationStage } from "@merit/ui/application-shell";

import { StoryEnvironment } from "../../../tests/storybook";
import { ContactsDirectory } from "./contacts";
import { configureContacts, emailOnlyContact, leah, longContact } from "./contacts.story-fixtures";

/** The directory route keeps search and the archived filter in its address. */
const DirectoryExample = (
  props: Pick<ComponentProps<typeof ContactsDirectory>, "workspaceSlug" | "contacts">,
) => <ContactsDirectory {...props} {...useDirectoryFilters()} />;

const meta = {
  title: "Features/Contacts/Directory",
  tags: ["!autodocs"],
  component: DirectoryExample,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: {
    workspaceSlug: "alder",
    contacts: [leah, longContact, emailOnlyContact],
  },
  decorators: [
    (Story) => (
      <StoryEnvironment>
        <ApplicationStage>
          <ApplicationPage
            width="full"
            locationKey="contacts"
            breadcrumb={null}
            breadcrumbLabel="Breadcrumb"
          >
            <Story />
          </ApplicationPage>
        </ApplicationStage>
      </StoryEnvironment>
    ),
  ],
  beforeEach: ({ args }) => configureContacts(args.contacts),
} satisfies Meta<typeof DirectoryExample>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Overview: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Leah Martin" })).toHaveAttribute(
      "href",
      "/app/alder/contacts/c4n7q2w9x5bd",
    );
    // The count is supporting text; the applications are listed on the contact's page.
    await expect(canvas.getByText("1 application")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "1 application" })).toBeNull();
  },
};

export const Empty: Story = {
  args: { contacts: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No contacts yet.")).toBeVisible();
  },
};

export const EmptyActive: Story = {
  args: { contacts: [{ ...leah, archived: true }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No active contacts.")).toBeVisible();
  },
};

export const EmptyArchived: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    await userEvent.click(body.getByRole("button", { name: /Status/ }));
    await userEvent.click(
      within(canvasElement.ownerDocument.body).getByRole("option", { name: "Archived" }),
    );
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByText("No archived contacts.")).toBeVisible();
  },
};

export const NoSearchResults: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(body.getByRole("searchbox", { name: "Find a contact" }), "Morgan");
    await expect(body.getByRole("button", { name: "Clear search" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByText("No contacts match your search.")).toBeVisible();
  },
};
