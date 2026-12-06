import type { ReactNode } from "react";

import type { Contact, ContactApplication } from "../contracts";

export type RenderApplicationLink = (
  record: Pick<ContactApplication, "publicId" | "title">,
  children: ReactNode,
  /** row presents a whole list row; tab opens the application at that section. */
  link: { variant: "inline" | "row"; tab?: "reviews" },
) => ReactNode;

/** Opens the contact's own page; children name the contact. */
export type RenderContactLink = (
  contact: Pick<Contact, "publicId">,
  children: ReactNode,
) => ReactNode;
