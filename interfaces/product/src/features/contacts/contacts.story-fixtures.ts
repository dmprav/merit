import { mocked } from "storybook/test";

import { materialVersionSchema } from "@merit/applications/domain";
import type { Contact, ContactApplication } from "@merit/contacts-web/contracts";
import type { PageSource } from "@merit/query/contracts";
import { reviewRevisionSchema } from "@merit/reviews/domain";

import {
  readContact,
  readContacts,
  saveContact,
  readContactApplications,
} from "./data/server/contacts.functions";

export const contactApplicationsSource = (
  key: string,
  applications: ContactApplication[],
): PageSource<ContactApplication> => ({
  queryKey: ["story-contact-applications", key],
  read: async (after) => {
    const start = after
      ? applications.findIndex((application) => application.publicId === after) + 1
      : 0;
    const entries = applications.slice(start, start + 20);
    return {
      entries,
      nextCursor: start + 20 < applications.length ? entries.at(-1)!.publicId : null,
    };
  },
});

const applicationTitles = [
  "Neighbour Table",
  "Saturday repair café",
  "School holiday kitchens",
  "Accessible garden paths",
  "Riverside youth studio",
  "Warm homes advice",
  "Library of useful things",
  "Neighbourhood cycling lessons",
  "Shared allotment tools",
  "Evening community transport",
  "Family reading circles",
  "New arrivals welcome kitchen",
  "Community orchard care",
  "Weekend nature club",
  "Youth music mentoring",
  "Market surplus pantry",
  "Accessible sports afternoons",
  "Volunteer kitchen training",
  "Neighbourhood oral histories",
  "Community sewing room",
  "Small business language support",
  "School uniform exchange",
  "Garden to kitchen workshops",
  "After-school makers",
  "Older neighbours walking group",
  "Community hall energy improvements",
  "Local food growing network",
  "Creative carers club",
  "Inclusive playground sessions",
  "Shared spaces for neighbourhood meals and intergenerational partnerships",
];

/** Forty-five applications across three rounds, so the list spans three pages of twenty. */
export const manyApplications: ContactApplication[] = Array.from({ length: 45 }, (_, index) => ({
  publicId: `k7m2p9x4n6${String(index).padStart(2, "0")}`,
  title:
    index < applicationTitles.length
      ? applicationTitles[index]!
      : `${applicationTitles[index - applicationTitles.length]!} follow-up`,
  roundTitle: ["Community grants 2026", "Neighbourhood partnerships 2025", "Stronger communities"][
    index % 3
  ]!,
  relationships:
    index % 3 === 0
      ? ["applicant_contact"]
      : index % 3 === 1
        ? ["review_requested"]
        : ["assessment_recorded"],
}));

export const leah = {
  id: "60000000-0000-4000-8000-000000000001",
  publicId: "c4n7q2w9x5bd",
  name: "Leah Martin",
  email: "leah@example.test",
  affiliation: "Neighbourhood Kitchen",
  archived: false,
  revision: 0,
  applicationTitles: ["Neighbour Table"],
  applicationsSource: contactApplicationsSource("leah", [
    {
      publicId: "k7m2p9x4n6rt",
      title: "Neighbour Table",
      roundTitle: "Community grants 2026",
      relationships: ["applicant_contact"],
    },
  ]),
} satisfies Contact;

export const longContact = {
  id: "60000000-0000-4000-8000-000000000002",
  publicId: "d5p8r3x6y2ce",
  name: "Alexandria Montgomery-Worthington",
  email: "alexandria@example.test",
  affiliation: "Community partnerships",
  archived: false,
  revision: 0,
} satisfies Contact;

export const emailOnlyContact = {
  id: "60000000-0000-4000-8000-000000000003",
  publicId: "e6q9s4y7z3df",
  name: "",
  email: "office@example.test",
  affiliation: "",
  archived: false,
  revision: 0,
} satisfies Contact;

/** In-memory transport outcomes shared by the directory, editor, and picker examples. */
export const configureContacts = (initial: Contact[]) => {
  let contacts = initial.map((contact) => ({ applicationTitles: [], ...contact }));
  mocked(readContactApplications).mockImplementation(async ({ data, signal }) => {
    const contact = contacts.find((item) => item.id === data.contactId);
    const page = await contact?.applicationsSource?.read(
      data.after,
      signal ?? new AbortController().signal,
    );
    return {
      status: "ok",
      applications: (page?.entries ?? []).map((entry) => ({
        applicationId: entry.publicId,
        roundId: "m7m2p9x4n6rt",
        title: entry.title,
        roundTitle: entry.roundTitle,
        relationships: entry.relationships,
        applicationVersion: materialVersionSchema.parse(1),
        intakeRevision: 0,
        reviewRevision: reviewRevisionSchema.parse(0),
        recommendationRevision: 0,
        decisionRevision: 0,
        intakeStatus: "in_preparation",
        withdrawn: false,
        requested: null,
        contactId: data.contactId,
        hasWorkingRevision: false,
      })),
      nextCursor: page?.nextCursor ?? null,
    };
  });
  mocked(readContacts).mockImplementation(async () => ({
    status: "ok",
    workspaceName: "Alder Foundation",
    contacts,
  }));
  mocked(readContact).mockImplementation(async ({ data }) => {
    const contact = contacts.find((item) => item.publicId === data.publicId);
    return contact
      ? {
          status: "ok",
          contact: {
            id: contact.id,
            publicId: contact.publicId,
            name: contact.name,
            email: contact.email,
            affiliation: contact.affiliation,
            archived: contact.archived,
            revision: contact.revision,
          },
        }
      : { status: "not_found" };
  });
  mocked(saveContact).mockImplementation(async ({ data }) => {
    const current = contacts.find((contact) => contact.id === data.contactId);
    if (data.action === "update" && !current) {
      return { status: "not_found" };
    }
    if (
      data.action !== "create" &&
      data.action !== "update" &&
      current?.revision !== data.expectedContactRevision
    ) {
      return { status: "conflict" };
    }
    const contact = {
      name: "",
      email: "",
      affiliation: "",
      archived: false,
      applicationTitles: [],
      ...current,
      ...("details" in data ? data.details : {}),
      organizationId: "preview-organization",
      id: data.contactId,
      // The database assigns a new contact's public ID; previews number theirs in order.
      publicId: current?.publicId ?? `n${String(contacts.length).padStart(11, "0")}`,
      revision: current ? current.revision + 1 : 0,
    };
    if (data.action === "archive" || data.action === "restore") {
      contact.archived = data.action === "archive";
    }
    contacts = [...contacts.filter((item) => item.id !== contact.id), contact];
    return { status: "ok", contact };
  });
};
