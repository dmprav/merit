/**
 * Labels of the fictional applications. A seeded copy hashes each label into the workspace's own
 * record ID, so the seed and the demo guide name the same records.
 */
export const exampleApplications = {
  neighbourTable: "A1",
  rideTogether: "A2",
  workshopSaturdays: "A3",
  harbourChoir: "A4",
} as const;

export type ExampleApplicationLabel =
  (typeof exampleApplications)[keyof typeof exampleApplications];

/** Labels of last year's ended round's applications, hashed into record IDs the same way. */
export const endedExampleApplications = {
  walkingFootball: "B1",
  filmNights: "B2",
  sharedAllotment: "B3",
} as const;

/** The two reviewers every example round shares, so they are the same workspace contacts. */
export const exampleReviewers = {
  sam: { contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c", reviewer: "Sam Morgan" },
  jules: { contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb", reviewer: "Jules Patel" },
} as const;
