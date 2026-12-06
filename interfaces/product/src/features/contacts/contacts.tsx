import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import {
  ContactPicker as Picker,
  ContactsDirectory as Directory,
} from "@merit/contacts-web/contacts";

import { RoutedLink } from "../../shared/routed-link";
import { contactLocation, contactsSearch } from "./contracts/contacts-location";

export const ContactPicker = (props: ComponentProps<typeof Picker>) => <Picker {...props} />;

export const ContactsDirectory = (
  props: Omit<ComponentProps<typeof Directory>, "renderApplicationLink" | "renderContactLink">,
) => (
  <Directory
    {...props}
    renderContactLink={(contact, children) => (
      <Link
        {...contactLocation(props.workspaceSlug, contact.publicId)}
        // The contact page's breadcrumb returns to this search and filter.
        search={contactsSearch({ q: props.search, archived: props.archived })}
      >
        {children}
      </Link>
    )}
    renderApplicationLink={(item, children, { variant, tab }) => (
      <RoutedLink
        variant={variant}
        to="/app/$workspaceSlug/applications/$applicationRef"
        params={{ workspaceSlug: props.workspaceSlug, applicationRef: item.publicId }}
        search={{ tab }}
      >
        {children}
      </RoutedLink>
    )}
  />
);
