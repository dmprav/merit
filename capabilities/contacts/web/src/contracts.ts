import type {
  DirectoryContact,
  ContactDirectory,
  ContactCommand,
  ContactService,
  SaveContactResult,
} from "@merit/contacts/api";
import type { PageSource } from "@merit/query/contracts";

/** The longest directory search a person can type or a directory address can carry. */
export const contactSearchMaxLength = 500;

export type ContactApplication = {
  publicId: string;
  title: string;
  roundTitle: string;
  relationships: ("applicant_contact" | "review_requested" | "assessment_recorded")[];
};

export type Contact = Omit<DirectoryContact, "applicationTitles"> & {
  applicationTitles?: string[];
  applicationsSource?: PageSource<ContactApplication>;
};

export type ContactsData = {
  contacts: Contact[];
  readFailed: boolean;
  save: (
    input: ContactCommand,
  ) => Promise<SaveContactResult | { status: "signed_out" | "unavailable" }>;
  refresh: () => Promise<void>;
  refreshCurrent: () => Promise<void>;
};

export type ContactsSource = {
  applications?: (workspaceSlug: string, contact: Contact) => PageSource<ContactApplication>;
  scope: (workspaceSlug: string) => readonly unknown[];
  read: (
    workspaceSlug: string,
    signal?: AbortSignal,
  ) => Promise<ContactDirectory | { status: "not_found" | "signed_out" | "unavailable" }>;
  readContact: (
    workspaceSlug: string,
    publicId: string,
    signal?: AbortSignal,
  ) => Promise<
    | Awaited<ReturnType<ContactService["getContactProfile"]>>
    | { status: "signed_out" | "unavailable" }
  >;
  save: ContactsData["save"];
};
