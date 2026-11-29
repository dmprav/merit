import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { encodeApplicationDetail, applicationView, roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";

import { GrantmakingMessagesProvider } from "../../messages";
import { ApplicationHistory } from "./application-history";
import type { ApplicationHistoryEntry } from "./application-history-model";

const round = roundView(makeRound());
const original = applicationView(makeApplication());

const application = (version: number) => ({
  ...original,
  version: materialVersionSchema.parse(version),
  submission: {
    ...original.submission!,
    version,
    answers: [
      {
        questionId: "d9a76bac-b7fa-5995-a7a3-60495c376bc6",
        question: "Delivery plan",
        response: `Delivery arrangements ${version}.`,
      },
    ],
  },
});

const entry = (
  revision: number,
  from: number,
  to: number,
  action: string,
): ApplicationHistoryEntry => ({
  revision,
  action,
  actor: "Dana Reed",
  provenance: { interface: "web" },
  reason: null,
  recordedAt: "2027-01-19T11:00:00Z",
  before: encodeApplicationDetail({ round, application: application(from) }).application,
  after: encodeApplicationDetail({ round, application: application(to) }).application,
});

it("compares the latest pair once older history pages load", () => {
  // The newest page holds only a contact correction of the current version.
  const correction = entry(5, 3, 3, "application.contact_corrected");
  const revision = entry(4, 2, 3, "application.revision_recorded");
  const { rerender } = render(
    <ApplicationHistory application={application(3)} history={[correction]} hasMore />,
    { wrapper: GrantmakingMessagesProvider },
  );

  rerender(<ApplicationHistory application={application(3)} history={[correction, revision]} />);

  expect(screen.getByRole("button", { name: /Compare from/ })).toHaveTextContent("Version 2");
  expect(screen.getByRole("button", { name: /Compare to/ })).toHaveTextContent(
    "Version 3 (current)",
  );
});
