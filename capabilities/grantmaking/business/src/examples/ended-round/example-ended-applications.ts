import { encodeMoney, fromMinorUnits } from "@merit/money";

import { criteriaVersion1 } from "../example-criteria";
import { endedExampleApplications } from "../example-labels";

/** The same reviewers as this year's round, so they are the same workspace contacts. */
const sam = { contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c", reviewer: "Sam Morgan" };
const jules = { contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb", reviewer: "Jules Patel" };

type ReceivedReview = {
  by: typeof sam;
  requestId: string;
  assessmentId: string;
  date: string;
  position: "Fund" | "Fund with a condition" | "Defer" | "Decline";
  amount: bigint;
  reasoning: string;
};

/** Each review was requested and received against version 1 of the application and criteria. */
const receivedReviews = (reviews: ReceivedReview[]) => ({
  revision: 0,
  requests: reviews.map((review) => ({
    id: review.requestId,
    contactId: review.by.contactId,
    reviewer: review.by.reviewer,
    applicationVersion: 1,
    criteriaVersion: 1,
    criteria: criteriaVersion1,
    status: "received" as const,
    recorder: null,
    closedBy: null,
  })),
  assessments: reviews.map((review) => ({
    id: review.assessmentId,
    contactId: review.by.contactId,
    reviewer: review.by.reviewer,
    requestId: review.requestId,
    previousId: null,
    versions: [
      {
        content: {
          applicationVersion: 1,
          criteriaVersion: 1,
          date: review.date,
          position: review.position,
          amount: encodeMoney(fromMinorUnits(review.amount)),
          reasoning: review.reasoning,
          observations: [],
        },
        criteria: criteriaVersion1,
        recorder: null,
        note: "",
      },
    ],
  })),
});

/** Dana Reed's recommendation, recorded the week before the committee met. */
const danaRecommends = (
  position: "Fund" | "Fund with a condition" | "Defer",
  allocation: bigint,
  reasoning: string,
) => ({
  position,
  allocation: fromMinorUnits(allocation),
  reasoning,
  recorded: { date: "2026-06-17", applicationVersion: 1 },
  author: { name: "Dana Reed" },
});

export const exampleWalkingFootball = {
  id: endedExampleApplications.walkingFootball,
  title: "Walking Football",
  version: 1,
  requested: fromMinorUnits(1400000n),
  summary:
    "Weekly walking-football sessions and a social half hour for men over 55 who have stopped playing team sport.",
  submission: {
    version: 1,
    organization: "Northside Sports Club",
    contact: "Callum Reid",
    submittedOn: "2026-05-11",
    projectPeriod: "September 2026–May 2027",
    answers: [
      {
        questionId: "b75105f2-9ced-408f-8623-fccd40ff7d8c",
        question: "Project overview",
        response:
          "Walking Football will run a weekly session for men over 55 who have stopped playing team sport, followed by a social half hour in the clubhouse. Nobody needs to be fit or to have played before.",
      },
      {
        questionId: "b1f75aa8-b920-49cd-9cfc-284db1050abb",
        question: "Community need",
        response:
          "Twenty-six men came to our three taster sessions, and 19 asked to join a regular group. Several told us they had not met anyone new since they retired.",
      },
      {
        questionId: "ef146af6-dba5-4472-9749-d36e889a0831",
        question: "Delivery plan",
        response:
          "A qualified coach will lead every session. The leisure centre has held the autumn pitch slot for us, and the booking will be confirmed once the centre publishes its timetable.",
      },
      {
        questionId: "e514aabc-da99-4679-8317-c791283c60cd",
        question: "Submitted budget breakdown (EUR)",
        response:
          "Coach: €6000.00\nPitch hire: €5000.00\nBalls, bibs and first aid: €1500.00\nRefreshments and outreach: €1500.00",
      },
    ],
  },
  evidence: [
    {
      version: 1,
      passage:
        "Twenty-six men came to our three taster sessions, and 19 asked to join a regular group. The leisure centre has held the autumn pitch slot for us.",
    },
  ],
  managerRecommendation: danaRecommends(
    "Fund with a condition",
    1400000n,
    "Fund in full once the leisure centre confirms the autumn pitch booking.",
  ),
  attention: [],
  intakeStatus: "ready",
  contactId: "d6d7c32d-9fdd-4752-b157-28854c4dafea",
  reviews: receivedReviews([
    {
      by: sam,
      requestId: "1d876b9b-688a-4a41-8cad-301b7f4b6b71",
      assessmentId: "800f9e2b-80f6-41b9-87e1-c131c27f5a5f",
      date: "2026-06-09",
      position: "Fund",
      amount: 1400000n,
      reasoning:
        "The taster sessions show real demand, and the social half hour is where the connections will form.",
    },
    {
      by: jules,
      requestId: "9813b6b8-75df-4212-add7-164fa4977641",
      assessmentId: "7f66a75f-4fc1-4ac9-9246-f03ead999659",
      date: "2026-06-11",
      position: "Fund with a condition",
      amount: 1400000n,
      reasoning: "Fund once the autumn pitch booking is confirmed; the sessions depend on it.",
    },
  ]),
};

export const exampleFilmNights = {
  id: endedExampleApplications.filmNights,
  title: "Film Nights",
  version: 1,
  requested: fromMinorUnits(1600000n),
  summary: "Monthly film screenings with a discussion supper at the riverside arts centre.",
  submission: {
    version: 1,
    organization: "Riverside Film Society",
    contact: "Hannah Weiss",
    submittedOn: "2026-05-13",
    projectPeriod: "October 2026–June 2027",
    answers: [
      {
        questionId: "91ac3e3f-5013-48d0-8751-b7fb53b461a3",
        question: "Project overview",
        response:
          "Film Nights will hold a monthly screening at the riverside arts centre, followed by a supper where the audience talks about the film.",
      },
      {
        questionId: "0812c622-d018-4bab-8815-719bcd380d77",
        question: "Community need",
        response:
          "Our members enjoy the screenings, and attendance has grown each season. Most of our audience already belongs to the society.",
      },
      {
        questionId: "fc51e9e8-d332-419e-8808-ae98f1210c72",
        question: "Delivery plan",
        response:
          "Volunteers from the society will choose the films, run the projector and prepare the supper. We will advertise through our newsletter.",
      },
      {
        questionId: "3a1ae87b-1ebe-4ea3-bbc6-15367baa31a2",
        question: "Submitted budget breakdown (EUR)",
        response:
          "Film licences: €4800.00\nVenue hire: €6000.00\nSuppers: €3600.00\nPublicity: €1600.00",
      },
    ],
  },
  evidence: [
    {
      version: 1,
      passage:
        "Most of our audience already belongs to the society. We will advertise through our newsletter.",
    },
  ],
  managerRecommendation: danaRecommends(
    "Defer",
    0n,
    "The plan does not yet show how it will reach people outside the society. Invite a revised proposal.",
  ),
  attention: [],
  intakeStatus: "ready",
  contactId: "efe0fe45-aed0-403d-90e0-fc4a21be2388",
  reviews: receivedReviews([
    {
      by: sam,
      requestId: "a7fdd246-d646-4846-a6ef-e93926a8b1c8",
      assessmentId: "30fccd30-a57d-4d12-b30b-2129b3ca4641",
      date: "2026-06-08",
      position: "Decline",
      amount: 0n,
      reasoning:
        "The screenings serve the society's members; nothing in the plan reaches people who find it hard to take part.",
    },
    {
      by: jules,
      requestId: "75341561-2166-4af6-bb27-bf5e4ae2bd12",
      assessmentId: "384c01b9-d9f8-4912-ba29-26c90166d93f",
      date: "2026-06-12",
      position: "Defer",
      amount: 0n,
      reasoning: "Ask how the society will invite people who are not already members.",
    },
  ]),
};

export const exampleSharedAllotment = {
  id: endedExampleApplications.sharedAllotment,
  title: "Shared Allotment",
  version: 1,
  requested: fromMinorUnits(1200000n),
  summary: "A shared allotment where neighbours grow food together, with weekly open sessions.",
  submission: {
    version: 1,
    organization: "Elm Street Growers",
    contact: "Marta Silva",
    submittedOn: "2026-05-15",
    projectPeriod: "August 2026–July 2027",
    answers: [
      {
        questionId: "dcdf711b-8223-4938-b8b7-7360077b032a",
        question: "Project overview",
        response:
          "Shared Allotment will turn a disused council plot into a garden that neighbours tend together, with a weekly open session where anyone can come and help.",
      },
      {
        questionId: "2edd3e18-f7ea-4c67-8c7c-bb9be4b6137f",
        question: "Community need",
        response:
          "Forty households on Elm Street signed up to take part. Many live in flats without a garden and told us they rarely speak to their neighbours.",
      },
      {
        questionId: "7f600237-9e2c-4610-972b-b2653282a991",
        question: "Delivery plan",
        response:
          "The council has agreed in principle to lease us the plot, and we expect the signed lease in early July. Our coordinator will run the open sessions from the first month.",
      },
      {
        questionId: "bec62c14-4334-4f77-aea9-c4a9faa5c0ea",
        question: "Submitted budget breakdown (EUR)",
        response:
          "Raised beds and tools: €4500.00\nWater connection: €2500.00\nSession coordinator: €4000.00\nSeeds and plants: €1000.00",
      },
    ],
  },
  evidence: [
    {
      version: 1,
      passage:
        "Forty households on Elm Street signed up to take part. The council has agreed in principle to lease us the plot, and we expect the signed lease in early July.",
    },
  ],
  managerRecommendation: danaRecommends(
    "Fund with a condition",
    1200000n,
    "Fund in full; the award proceeds once the council signs the plot lease.",
  ),
  attention: [],
  intakeStatus: "ready",
  contactId: "b75b50a2-5f58-4bb9-a31d-41b635d1f00b",
  reviews: receivedReviews([
    {
      by: sam,
      requestId: "a66b0001-9a15-41f8-a3c9-5081d6ab17b0",
      assessmentId: "6f81cdf9-758d-463c-85b5-fd24231a67eb",
      date: "2026-06-10",
      position: "Fund",
      amount: 1200000n,
      reasoning: "Strong local demand and modest costs. The open sessions welcome anyone.",
    },
    {
      by: jules,
      requestId: "aebf9397-b911-482d-99a2-e799443d7d2e",
      assessmentId: "dd9b3958-e7ec-4f0e-ab4a-bf571b339a8a",
      date: "2026-06-12",
      position: "Defer",
      amount: 0n,
      reasoning: "Wait for the signed lease. Without the plot there is no project.",
    },
  ]),
};
