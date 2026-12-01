import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage } from "@merit/drafts/testing";

import type { DecisionData } from "../../contracts/decisions";
import { DraftContext, useDecisionDraftStore } from "../../controllers/decisions/decision-drafts";
import {
  decisionApplication,
  decisionRound,
  oneVersion,
  twoVersions,
} from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationDecision } from "./application-decision";

const Store = ({ children }: { children: ReactNode }) => (
  <GrantmakingMessagesProvider>
    <DraftContext value={useDecisionDraftStore("scout-account").value}>{children}</DraftContext>
  </GrantmakingMessagesProvider>
);

const page = (data: DecisionData) => (
  <Store>
    <ApplicationDecision
      applicationKey="alder/application"
      application={decisionApplication}
      round={decisionRound}
      data={data}
    />
  </Store>
);

it("leaves no draft indicator after opening and closing an untouched editor while the decision changed", async () => {
  const user = userEvent.setup();
  const save = vi.fn<DecisionData["save"]>();
  const refresh = vi.fn<DecisionData["refresh"]>(async () => undefined);
  const view = render(page({ revision: 1, versions: oneVersion, save, refresh }));

  await user.click(await screen.findByRole("button", { name: /Change decision for/ }));
  // The editor opens with the seeded draft; the person does not type anything.
  await screen.findByRole("form");

  // A colleague records an amended decision while the editor is open.
  view.rerender(page({ revision: 2, versions: twoVersions, save, refresh }));
  expect(await screen.findByRole("button", { name: "Record amended decision" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close" }));

  // "Opening and closing an untouched editor leaves no draft indicator."
  const action = await screen.findByRole("button", { name: /decision for/ });
  expect(action).not.toHaveAttribute("data-draft");
  expect(action).toHaveAccessibleName(/^Change decision for/);
  await waitFor(async () =>
    expect((await readDraftStorage("scout-account", "decisions"))["alder/application"]).toBe(
      undefined,
    ),
  );
});

it("control: leaves no draft indicator after closing an untouched editor when nothing changed", async () => {
  const user = userEvent.setup();
  const save = vi.fn<DecisionData["save"]>();
  const refresh = vi.fn<DecisionData["refresh"]>(async () => undefined);
  render(page({ revision: 1, versions: oneVersion, save, refresh }));
  await user.click(await screen.findByRole("button", { name: /Change decision for/ }));
  await screen.findByRole("form");
  await user.click(screen.getByRole("button", { name: "Close" }));
  const action = await screen.findByRole("button", { name: /decision for/ });
  expect(action).not.toHaveAttribute("data-draft");
});
