import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { ApplicationStage } from "@merit/ui/application-shell";

import { StoryEnvironment } from "../../../tests/storybook";
import { ContactScreen } from "./contact-screen";
import { emailOnlyContact, leah, longContact } from "./contacts.story-fixtures";
import { contactsLocation } from "./contracts/contacts-location";

const meta = {
  title: "Features/Contacts/Contact page",
  tags: ["!autodocs"],
  component: ContactScreen,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: { contact: leah, contactsLocation: contactsLocation("alder") },
  decorators: [
    (Story, { args }) => (
      <StoryEnvironment path={`/app/alder/contacts/${args.contact.publicId}`}>
        <ApplicationStage>
          <Story />
        </ApplicationStage>
      </StoryEnvironment>
    ),
  ],
} satisfies Meta<typeof ContactScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Overview: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Leah Martin" })).toBeVisible();
    await expect(
      within(canvas.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", {
        name: "Contacts",
      }),
    ).toHaveAttribute("href", "/app/alder/contacts");
  },
};

export const LongDetails: Story = {
  args: {
    contact: {
      ...longContact,
      email: "alexandria.montgomery-worthington@community-partnerships.example.test",
      affiliation: "Neighbourhood partnerships and accessible community activities programme",
    },
  },
};

export const MissingDetails: Story = {
  args: { contact: emailOnlyContact },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "office@example.test" }),
    ).toBeVisible();
    await expect(canvas.getAllByText("Not provided")).toHaveLength(1);
  },
};

export const Archived: Story = {
  args: { contact: { ...leah, archived: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Archived")).toBeVisible();
  },
};
