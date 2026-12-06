import { contactSearchMaxLength } from "@merit/contacts-web/contracts";

/** The directory's search and archived filter, kept in its address so a return restores them. */
export type ContactsSearch = { q?: string; archived?: boolean };

export const contactsSearch = (search: Record<string, unknown>): ContactsSearch => {
  const q = typeof search.q === "string" ? search.q.trim() : "";
  return {
    q: q && q.length <= contactSearchMaxLength ? q : undefined,
    archived: search.archived === true || undefined,
  };
};

export const contactsLocation = (workspaceSlug: string, search: ContactsSearch = {}) => ({
  to: "/app/$workspaceSlug/contacts" as const,
  params: { workspaceSlug },
  search,
});

/** The contact page's address names the contact by public ID only, never by name. */
export const contactLocation = (workspaceSlug: string, publicId: string) => ({
  to: "/app/$workspaceSlug/contacts/$contactPublicId" as const,
  params: { workspaceSlug, contactPublicId: publicId },
});
