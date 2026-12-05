import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";

import type { ApplicationList } from "../../../contracts/application-list";
import { GrantmakingMessagesProvider } from "../../../messages";
import { FundingRoundView } from "./funding-round-view";

// While a search, filter, or sort is settling, useApplicationList returns an empty page with loading set.
it("announces loading rather than zero matches while the round's application page is pending", () => {
  const round = roundView(
    makeRound({
      applications: [
        makeApplication({ id: "first", title: "Neighbour Table" }),
        makeApplication({ id: "second", title: "Ride Together" }),
      ],
    }),
  );
  const pending: ApplicationList = {
    applications: [],
    query: "ride",
    onQueryChange: () => {},
    filter: {},
    onFilterChange: () => {},
    sorting: null,
    onSortingChange: () => {},
    pagination: {
      total: 0,
      matching: 0,
      offset: 0,
      loading: true,
      failed: false,
      retrying: false,
      onPrevious: () => {},
      onNext: () => {},
      onRetry: () => {},
    },
  };

  const { rerender } = render(
    <FundingRoundView round={round} section="applications" applicationList={pending} />,
    { wrapper: GrantmakingMessagesProvider },
  );

  expect(screen.getByRole("status")).toHaveTextContent("Loading applications…");

  rerender(
    <FundingRoundView
      round={round}
      section="applications"
      applicationList={{
        ...pending,
        pagination: { ...pending.pagination, total: 8 },
      }}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent("0 of 2 applications");
});
