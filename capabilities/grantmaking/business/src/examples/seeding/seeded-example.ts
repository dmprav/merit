import { encodeDecision } from "@merit/decisions/domain";

import type { encodeRoundOverview } from "../../domain/encoding";
import type { FundingRoundOverview } from "../../domain/model";
import { shiftCalendarDate, shiftInstant } from "../dated-example";
import type { ExampleDecisionHistory } from "../example-decision-history";

type EncodedApplication = ReturnType<typeof encodeRoundOverview>["applications"][number];

/** Every applicant and reviewer the example rounds name, as the contacts a seed creates. */
export const examplePeople = (rounds: readonly FundingRoundOverview[]) =>
  rounds
    .flatMap((round) => round.applications)
    .flatMap((application) => [
      ...(application.contactId
        ? [
            {
              id: application.contactId,
              name: application.submission?.contact ?? "",
              email: application.submission?.contactEmail,
            },
          ]
        : []),
      ...[...application.reviews.requests, ...application.reviews.assessments].map((review) => ({
        id: review.contactId,
        name: review.reviewer,
      })),
    ]);

/** An authored application with the workspace's own record and contact IDs. */
export const seededContent = (
  application: EncodedApplication,
  applicationIds: Readonly<Record<string, string>>,
  contactIds: ReadonlyMap<string, string>,
) => {
  const reviews = structuredClone(application.reviews);
  for (const review of [...reviews.requests, ...reviews.assessments]) {
    const contactId = contactIds.get(review.contactId);
    if (!contactId) {
      throw new Error(`Missing seeded contact for review: ${review.contactId}`);
    }
    review.contactId = contactId;
  }

  const seededApplicationId = applicationIds[application.id];
  if (!seededApplicationId) {
    throw new Error(`Missing seeded ID for application: ${application.id}`);
  }
  return {
    ...application,
    id: seededApplicationId,
    reviews,
    contactId: application.contactId ? (contactIds.get(application.contactId) ?? null) : null,
  };
};

/** The afternoon a prepared decision version was recorded, on its decision date. */
const decisionRecordedAt = (decision: { decisionDate: string }, days: number) =>
  shiftInstant(new Date(`${decision.decisionDate}T16:00:00Z`), days);

/**
 * An application's prepared decision and its amendment, dated with the rest of the example and
 * each recorded that afternoon, so the seeded versions are ones the form accepts.
 */
export const datedDecisions = (
  history: ExampleDecisionHistory,
  applicationId: string,
  days: number,
) => {
  const [decision, amendment] = history[applicationId] ?? [];
  if (!decision) {
    return {};
  }
  const recorded = {
    decision: encodeDecision({
      ...decision,
      decisionDate: shiftCalendarDate(decision.decisionDate, days),
      recordedAt: decisionRecordedAt(decision, days).toISOString(),
    }),
  };
  if (!amendment) {
    return recorded;
  }
  const { recorder, ...content } = amendment;
  return {
    ...recorded,
    decisionAmendment: {
      content: { ...content, decisionDate: shiftCalendarDate(content.decisionDate, days) },
      recorderName: recorder.name,
      recordedAt: decisionRecordedAt(amendment, days),
    },
  };
};
