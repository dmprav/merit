import type { Database } from "@merit/db";
import type { LockedWorkspace } from "@merit/organizations/locks";

import type { ApplicationLink } from "../domain/linked-applications";

/** Every link the supplying capability records between a contact and an application. */
type ApplicationLinks = (db: Database, organizationId: string) => Promise<ApplicationLink[]>;

/** Grant work supplied by application assembly. */
export interface ContactGrantWork {
  /** Applications whose applicant contact is the person, supplied by Applications. */
  applications: { applicationLinks: ApplicationLinks };
  /** Review requests and assessments involving the person, supplied by Reviews. */
  reviews: {
    applicationLinks: ApplicationLinks;
    outstandingRequests: (
      locked: LockedWorkspace,
      contactId: string,
    ) => Promise<{ publicId: string; title: string }[]>;
  };
}
