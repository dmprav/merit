import { expect, it } from "vite-plus/test";

import { commitsFunding, prepareDecision } from "@merit/decisions/domain";
import { encodeMoney, parseMoney, sum } from "@merit/money";

import { encodeRoundOverview } from "../../domain/encoding";
import { criteriaVersion1 } from "../example-criteria";
import { exampleRoundChanges, exampleRound } from "../example-data";
import { endedExampleApplications } from "../example-labels";
import { datedExampleOverview, exampleDating, getExampleRound } from "../get-example-round";
import {
  exampleEndedCommitted,
  exampleEndedConditionsConfirmed,
  exampleEndedDecisionHistory,
  exampleEndedRound,
  exampleEndedRoundEndedAt,
} from "./example-ended-round";

const days = (from: string, to: string) =>
  (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000;

it("funds one application with conditions, declines one and funds the deferred one later", () => {
  const outcomes = Object.fromEntries(
    Object.entries(exampleEndedDecisionHistory).map(([id, versions]) => [
      id,
      versions.map((version) => version.outcome),
    ]),
  );

  expect(outcomes).toEqual({
    [endedExampleApplications.walkingFootball]: ["Fund with conditions"],
    [endedExampleApplications.filmNights]: ["Decline"],
    [endedExampleApplications.sharedAllotment]: ["Defer", "Fund"],
  });
  expect(encodeMoney(exampleEndedCommitted)).toEqual({ minorUnits: "2600000", currency: "EUR" });
  expect(encodeMoney(exampleEndedRound.budget!)).toEqual({
    minorUnits: "4000000",
    currency: "EUR",
  });
});

it("keeps every decision version one the decision form accepts", () => {
  for (const versions of Object.values(exampleEndedDecisionHistory)) {
    let current: Parameters<typeof prepareDecision>[0] = null;
    for (const version of versions) {
      const {
        recorder: _recorder,
        applicationVersion: _version,
        ...content
      } = {
        applicationVersion: null,
        ...version,
      };
      expect(
        prepareDecision(current, content, `${version.decisionDate}T16:00:00Z`),
        version.reason,
      ).toMatchObject({ ok: true });
      current = version;
    }
  }
});

it("keeps each itemized budget equal to its request and each funded decision within it", () => {
  for (const application of exampleEndedRound.applications) {
    const lines = application
      .submission!.answers.find((answer) => answer.question === "Submitted budget breakdown (EUR)")!
      .response.split("\n")
      .map((line) => parseMoney(line.split(": €")[1]!));
    const amounts = lines.map((line) => (line.ok ? line.value : null));
    expect(amounts).not.toContain(null);
    expect(encodeMoney(sum(amounts.filter((amount) => amount !== null)))).toEqual(
      encodeMoney(application.requested!),
    );

    const decision = exampleEndedDecisionHistory[application.id]!.at(-1)!;
    if (commitsFunding(decision.outcome)) {
      expect(encodeMoney(decision.amount)).toEqual(encodeMoney(application.requested!));
    }
  }
});

it("has two received reviews and Dana's recommendation for every application", () => {
  for (const application of encodeRoundOverview(exampleEndedRound).applications) {
    expect(
      application.reviews.requests.map((request) => [request.reviewer, request.status]),
    ).toEqual([
      ["Sam Morgan", "received"],
      ["Jules Patel", "received"],
    ]);
    expect(application.reviews.assessments).toHaveLength(2);
    expect(application.managerRecommendation?.author?.name).toBe("Dana Reed");
  }
  expect(exampleEndedRound.criteria).toEqual(criteriaVersion1);
  expect(exampleEndedRound.foundation).toBe(exampleRound.foundation);
});

it("meets seven months before this year's committee and ends two weeks after its own", () => {
  const meeting = exampleEndedRound.meetingDate!;
  const amendment = exampleEndedDecisionHistory[endedExampleApplications.sharedAllotment]![1]!;

  expect(Math.round(days(meeting, exampleRound.meetingDate!) / 30)).toBe(7);
  expect(days(meeting, amendment.decisionDate)).toBe(10);
  expect(days(meeting, exampleEndedRoundEndedAt.slice(0, 10))).toBe(14);
  // The condition was confirmed and the deferral lifted before the round ended.
  expect(exampleEndedConditionsConfirmed.confirmedAt < exampleEndedRoundEndedAt).toBe(true);
  expect(`${amendment.decisionDate}T16:00:00Z` < exampleEndedRoundEndedAt).toBe(true);
  // Everything happened before this year's round was prepared.
  expect(exampleEndedRoundEndedAt < exampleRoundChanges.budget.recordedAt).toBe(true);
});

it("names the year before this year's round in a seeded copy", () => {
  for (const seededAt of [new Date("2026-12-06T09:00:00Z"), new Date("2027-04-20T09:00:00Z")]) {
    const current = getExampleRound(seededAt);
    const ended = datedExampleOverview(exampleEndedRound, exampleDating(seededAt));
    const year = Number(current.title.slice(-4));

    expect(ended.title).toBe(`Local Connections ${year - 1}`);
    expect(ended.meetingDate! < current.meetingDate).toBe(true);
    expect(ended.applications[0]?.submission?.projectPeriod).toMatch(
      new RegExp(`${year - 1}.*${year}`),
    );
  }
});
