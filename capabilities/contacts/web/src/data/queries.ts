import { queryOptions } from "@tanstack/react-query";

import { available } from "@merit/query";

import type { ContactsSource } from "../contracts";

export const contactsOptions = (workspaceSlug: string, source: ContactsSource) =>
  queryOptions({
    queryKey: [...source.scope(workspaceSlug), "contacts"],
    queryFn: async ({ signal }) => available(await source.read(workspaceSlug, signal)),
  });

/** Shares the directory's scope, so saves and refreshes there also refresh an open contact page. */
export const contactOptions = (workspaceSlug: string, publicId: string, source: ContactsSource) =>
  queryOptions({
    queryKey: [...source.scope(workspaceSlug), "contact", publicId],
    queryFn: async ({ signal }) =>
      available(await source.readContact(workspaceSlug, publicId, signal)),
  });
