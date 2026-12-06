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
