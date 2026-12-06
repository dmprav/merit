import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Contact, ContactsData } from "../contracts";
import { contactOptions, contactsOptions } from "./queries";
import { useContactsSource } from "./source";

/**
 * Saving and refreshing contacts, with no query observer: the caller supplies the read it shows,
 * and `currentKey` names it, so a refresh reads only what is on screen.
 */
const useContactsCommands = (
  workspaceSlug: string,
  currentKey: readonly unknown[],
): Pick<ContactsData, "save" | "refresh" | "refreshCurrent"> => {
  const client = useQueryClient();
  const source = useContactsSource();
  const directoryKey = contactsOptions(workspaceSlug, source).queryKey;
  const mutation = useMutation({ mutationFn: source.save });

  return {
    refreshCurrent: async () => {
      await client.invalidateQueries({ queryKey: currentKey, exact: true }, { throwOnError: true });
    },
    refresh: async () => {
      await client.invalidateQueries(
        { queryKey: source.scope(workspaceSlug) },
        { throwOnError: true },
      );
    },
    save: async (input) => {
      const result = await mutation.mutateAsync(input);
      if (result.status === "ok") {
        // A directory that was never read has nothing to patch; the patch then does nothing. `exact`
        // leaves the applications lists under the same key prefix to finish loading.
        await client.cancelQueries({ queryKey: directoryKey, exact: true });
        client.setQueryData(directoryKey, (old) =>
          old?.status === "ok"
            ? {
                ...old,
                contacts: [
                  ...old.contacts.filter((item) => item.id !== result.contact.id),
                  {
                    ...result.contact,
                    applicationTitles:
                      old.contacts.find((item) => item.id === result.contact.id)
                        ?.applicationTitles ?? [],
                  },
                ],
              }
            : old,
        );
        await client.invalidateQueries({
          queryKey: source.scope(workspaceSlug),
          refetchType: "none",
        });
      }

      return result;
    },
  };
};

export const useWorkspaceContacts = (
  workspaceSlug: string,
  initial: Contact[] = [],
): ContactsData => {
  const source = useContactsSource();
  const options = contactsOptions(workspaceSlug, source);
  const query = useQuery(options);
  const commands = useContactsCommands(workspaceSlug, options.queryKey);

  return {
    ...commands,
    contacts: query.data?.status === "ok" ? query.data.contacts : initial,
    readFailed: query.isError,
  };
};

/**
 * The contact page's data: the one contact the route read, never the directory. Saving still
 * patches a directory that is cached, and refreshing reads the route's contact and applications.
 */
export const useWorkspaceContact = (workspaceSlug: string, contact: Contact) => {
  const source = useContactsSource();
  const commands = useContactsCommands(
    workspaceSlug,
    contactOptions(workspaceSlug, contact.publicId, source).queryKey,
  );

  return {
    data: { ...commands, contacts: [contact], readFailed: false } satisfies ContactsData,
    applicationsSource: source.applications?.(workspaceSlug, contact),
  };
};
