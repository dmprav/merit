import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage } from "@merit/drafts/testing";
import { fromMinorUnits } from "@merit/money";

import type {
  RecommendationApplication,
  RecommendationData,
} from "../../contracts/recommendations";
import {
  DraftContext,
  useRecommendationDraftStore,
} from "../../controllers/recommendations/recommendation-drafts";
import { application, roundForRecommendation } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationRecommendation } from "./application-recommendation";

const Store = ({ children }: { children: ReactNode }) => (
  <GrantmakingMessagesProvider>
    <DraftContext value={useRecommendationDraftStore("scout-account").value}>
      {children}
    </DraftContext>
  </GrantmakingMessagesProvider>
);

const page = (selected: RecommendationApplication, data: RecommendationData) => (
  <Store>
    <ApplicationRecommendation
      applicationKey="alder/application"
      application={selected}
      round={roundForRecommendation(selected.managerRecommendation)}
      data={data}
    />
  </Store>
);

it("leaves no draft indicator after closing an untouched editor while the recommendation changed", async () => {
  const user = userEvent.setup();
  const save = vi.fn<RecommendationData["save"]>();
  const refresh = vi.fn<RecommendationData["refresh"]>(async () => undefined);
  const view = render(page(application, { revision: 1, save, refresh }));

  await user.click(await screen.findByRole("button", { name: /Edit recommendation for/ }));
  await screen.findByRole("form");

  // A colleague saves a different recommendation while this editor is open and untouched.
  const changed: RecommendationApplication = {
    ...application,
    managerRecommendation: {
      position: "Fund",
      allocation: fromMinorUnits(1200000n),
      reasoning: "Halved after the panel.",
    },
  };
  view.rerender(page(changed, { revision: 2, save, refresh }));
  expect(await screen.findByRole("button", { name: "Replace saved recommendation" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close" }));

  // "Opening and closing an untouched editor leaves no draft indicator."
  const action = await screen.findByRole("button", { name: /recommendation for/ });
  expect(action).not.toHaveAttribute("data-draft");
  await waitFor(async () =>
    expect((await readDraftStorage("scout-account", "recommendations"))["alder/application"]).toBe(
      undefined,
    ),
  );
});
