import { contactOptions as contact, contactsOptions as options } from "@merit/contacts-web/data";

import { contactsSource } from "./source";

export const contactsOptions = (workspaceSlug: string) => options(workspaceSlug, contactsSource);

export const contactOptions = (workspaceSlug: string, publicId: string) =>
  contact(workspaceSlug, publicId, contactsSource);
