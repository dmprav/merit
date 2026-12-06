import { assert, expect, it } from "vite-plus/test";

import { encodeMoney, sum, parseMoney } from "@merit/money";
import { aiReviewInput, verifyAiReviewOutput } from "@merit/reviews/domain";

import { exampleAiReviewProvider, exampleAiReviews } from "./example-ai-reviews";
import { criteria, criteriaVersion1 } from "./example-criteria";
import { exampleProjectsStart } from "./example-data";
import { getExampleRound } from "./get-example-round";

it("keeps each fictional itemized budget equal to the requested amount", () => {
  for (const application of getExampleRound().applications) {
    const budget = application.submission!.answers.find(
      (answer) => answer.question === "Submitted budget breakdown (EUR)",
    )!;
    const amounts = budget.response.split("\n").map((line) => {
      const amountText = line.split(": €")[1];

      assert.isDefined(amountText);

      const amount = parseMoney(amountText);

      if (!amount.ok) {
        throw new Error("Invalid fixture budget line");
      }

      return amount.value;
    });

    expect(encodeMoney(sum(amounts))).toEqual(encodeMoney(application.requested!));
  }
});

it("counts conditional allocations in full and separates outdated from missing reviews", () => {
  const round = getExampleRound();

  expect({
    ...round.totals,
    requested: encodeMoney(round.totals.requested),
    proposed: encodeMoney(round.totals.proposed),
    remaining: encodeMoney(round.totals.remaining!),
    committed: encodeMoney(round.totals.committed),
    available: encodeMoney(round.totals.available!),
  }).toEqual({
    unknownRequests: 0,
    withdrawnApplications: 0,
    requested: { minorUnits: "7400000", currency: "EUR" },
    proposed: { minorUnits: "5200000", currency: "EUR" },
    remaining: { minorUnits: "800000", currency: "EUR" },
    committed: { minorUnits: "2400000", currency: "EUR" },
    available: { minorUnits: "3600000", currency: "EUR" },
    reviews: { assigned: 6, submitted: 5, current: 3, outdated: 2, outstanding: 1, unknown: 0 },
  });
  assert.isDefined(round.applications[2]);
  assert.isDefined(round.applications[2].assessments[1]);
  expect(round.applications[2].assessments.map((review) => review.status)).toEqual([
    "outdated",
    "outstanding",
  ]);
  expect(round.applications[2].assessments[1].submission).toBeNull();
  expect(encodeMoney(round.applications[2].managerRecommendation!.allocation).minorUnits).toBe("0");
});

it("leaves only Sam Morgan's Neighbour Table assessment on the first criteria version", () => {
  const round = getExampleRound();
  const reviews = round.applications.flatMap((application) => [
    ...application.reviews.requests.map((request) => ({
      reviewer: request.reviewer,
      criteriaVersion: request.criteriaVersion,
      application: application.title,
      kind: "request",
    })),
    ...application.reviews.assessments.flatMap((assessment) =>
      assessment.versions.map((version) => ({
        reviewer: assessment.reviewer,
        criteriaVersion: version.content.criteriaVersion,
        application: application.title,
        kind: "assessment",
      })),
    ),
  ]);
  const older = reviews.filter((review) => review.criteriaVersion === 1);

  expect(round.criteriaVersion).toBe(2);
  expect(round.criteriaHistory.map((entry) => entry.version)).toEqual([1, 2]);
  expect(older.map(({ application, reviewer, kind }) => [application, reviewer, kind])).toEqual([
    ["Neighbour Table", "Sam Morgan", "request"],
    ["Neighbour Table", "Sam Morgan", "assessment"],
  ]);
  expect(round.criteriaHistory[0]?.criteria.map(({ id }) => id)).toEqual(
    round.criteria.map(({ id }) => id),
  );
});

it("differs between criteria versions only in the Community connection description", () => {
  const changed = criteria.flatMap((criterion, index) => {
    const earlier = criteriaVersion1[index]!;
    return Object.keys(criterion)
      .filter(
        (field) =>
          criterion[field as keyof typeof criterion] !== earlier[field as keyof typeof earlier],
      )
      .map((field) => `${criterion.title}.${field}`);
  });

  expect(criteria).toHaveLength(criteriaVersion1.length);
  expect(changed).toEqual(["Community connection.description"]);
});

it("keeps each read independent", () => {
  const round = getExampleRound();
  const application = round.applications[0];

  assert.isDefined(application);

  const evidence = application.evidence[0];

  assert.isDefined(evidence);

  evidence.passage = "Changed by a caller";
  const freshApplication = getExampleRound().applications[0];

  assert.isDefined(freshApplication);

  const freshEvidence = freshApplication.evidence[0];

  assert.isDefined(freshEvidence);
  expect(freshEvidence.passage).toContain("We did not count unique people");
});

it("prepares one AI review per example application, each consistent with its material", () => {
  const round = getExampleRound();
  expect(Object.keys(exampleAiReviews).sort()).toEqual(
    round.applications.map((application) => application.id).sort(),
  );
  expect(exampleAiReviewProvider).toEqual({ provider: "Example", model: "Prepared example" });
  for (const application of round.applications) {
    const input = aiReviewInput(
      {
        title: application.title,
        version: application.version,
        requested: application.requested && encodeMoney(application.requested),
        submission: application.submission,
        evidence: application.evidence,
      },
      round.criteria,
    );
    const prepared = exampleAiReviews[application.id];
    assert.isDefined(prepared);
    expect(verifyAiReviewOutput(input, prepared)).toMatchObject({ ok: true });
    expect(prepared.position).toBe(application.managerRecommendation?.position);
    expect(encodeMoney(application.managerRecommendation!.allocation)).toEqual(prepared.amount);
  }
});

it("dates a seeded copy before its seed day with the committee meeting ahead", () => {
  const authored = getExampleRound();
  const seeded = getExampleRound(new Date("2026-12-05T08:30:00Z"));

  expect(seeded.snapshotDate).toBe("2026-12-04");
  // The committee meets after the seven-day copy expires.
  expect(seeded.meetingDate).toBe("2026-12-12");
  expect(seeded.applications.map((application) => application.submission?.submittedOn)).toEqual([
    "2026-11-24",
    "2026-11-25",
    "2026-12-03",
  ]);
  expect(encodeMoney(seeded.totals.committed)).toEqual(encodeMoney(authored.totals.committed));
  expect(seeded.title).toBe(authored.title);
});

it("names the funded year in a seeded copy so its projects start after the committee meets", () => {
  const seeded = getExampleRound(new Date("2027-02-25T08:30:00Z"));

  expect(seeded.meetingDate).toBe("2027-03-04");
  expect(seeded.title).toBe("Local Connections 2028");
  expect(seeded.applications.map((application) => application.submission?.projectPeriod)).toEqual([
    "March–August 2028",
    "April–November 2028",
    "April–September 2028",
  ]);
});

it("starts every authored project in the round's year, no earlier than the projects' start", () => {
  const round = getExampleRound();
  const months = Array.from({ length: 12 }, (_, index) =>
    new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(
      Date.UTC(2027, index, 1),
    ),
  );
  const startMonth = Number(exampleProjectsStart.slice(5, 7));

  expect(round.title.endsWith(exampleProjectsStart.slice(0, 4))).toBe(true);
  expect(round.meetingDate < exampleProjectsStart).toBe(true);
  for (const application of round.applications) {
    const period = application.submission!.projectPeriod!;

    expect(period.endsWith(exampleProjectsStart.slice(0, 4))).toBe(true);
    expect(months.indexOf(period.split("–")[0]!) + 1).toBeGreaterThanOrEqual(startMonth);
  }
});
