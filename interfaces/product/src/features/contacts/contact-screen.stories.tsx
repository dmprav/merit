import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within, mocked } from "storybook/test";

import { ApplicationStage } from "@merit/ui/application-shell";

import { StoryEnvironment } from "../../../tests/storybook";
import { ContactScreen } from "./contact-screen";
import {
  configureContacts,
  contactApplicationsSource,
  emailOnlyContact,
  leah,
  longContact,
  manyApplications,
} from "./contacts.story-fixtures";
import { contactsLocation } from "./contracts/contacts-location";
import { saveContact } from "./data/server/contacts.functions";

const meta = {
  title: "Features/Contacts/Contact page",
  tags: ["!autodocs"],
  component: ContactScreen,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: {
    workspaceSlug: "alder",
    contact: leah,
    contactsLocation: contactsLocation("alder"),
  },
  decorators: [
    (Story, { args }) => (
      <StoryEnvironment path={`/app/alder/contacts/${args.contact.publicId}`}>
        <ApplicationStage>
          <Story />
        </ApplicationStage>
      </StoryEnvironment>
    ),
  ],
  beforeEach: ({ args }) => configureContacts([args.contact]),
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
    await expect(canvas.getByRole("heading", { level: 2, name: "Applications" })).toBeVisible();
    await expect(
      await canvas.findByRole("link", {
        name: "Neighbour Table Contact for the applicant in Community grants 2026",
      }),
    ).toHaveAttribute("href", "/app/alder/applications/k7m2p9x4n6rt");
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
    await expect(await canvas.findByText("No related applications")).toBeVisible();
  },
};

export const Archived: Story = {
  args: { contact: { ...leah, archived: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Archived")).toBeVisible();
  },
};

export const ManyApplications: Story = {
  args: {
    contact: { ...leah, applicationsSource: contactApplicationsSource("many", manyApplications) },
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByRole("link", { name: /in / })).toHaveLength(20));
    await expect(canvas.getAllByRole("link", { name: /in / })[0]).toHaveAttribute(
      "href",
      "/app/alder/applications/k7m2p9x4n600",
    );
    await expect(canvas.getByRole("button", { name: "Load more applications" })).toBeVisible();
  },
};

export const MultipleRelationships: Story = {
  args: {
    contact: {
      ...leah,
      applicationsSource: contactApplicationsSource("multiple-relationships", [
        {
          publicId: "k7m2p9x4n6rt",
          title: "Neighbour Table",
          roundTitle: "Community grants 2026",
          relationships: ["applicant_contact", "review_requested", "assessment_recorded"],
        },
      ]),
    },
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("link", {
        name: "Neighbour Table Contact for the applicant, Asked to review, Provided an assessment in Community grants 2026",
      }),
    ).toBeVisible();
  },
};

export const NoApplications: Story = {
  args: { contact: { ...leah, applicationsSource: contactApplicationsSource("none", []) } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No related applications")).toBeVisible();
  },
};

export const ArchiveBlockedByReviews: Story = {
  beforeEach: () => {
    mocked(saveContact).mockResolvedValueOnce({
      status: "invalid",
      error: "outstanding_requests",
      outstanding: [{ publicId: "k7m2p9x4n6rt", title: "Neighbour Table" }],
    });
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Leah Martin" }));
    await userEvent.click(
      within(canvasElement.ownerDocument.body).getByRole("menuitem", { name: "Archive" }),
    );
    await expect(
      await canvas.findByText(
        "Resolve these outstanding review requests before archiving this contact:",
      ),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Neighbour Table" })).toHaveAttribute(
      "href",
      "/app/alder/applications/k7m2p9x4n6rt?tab=reviews",
    );
    await expect(canvas.queryByText("Archived")).toBeNull();
  },
};
