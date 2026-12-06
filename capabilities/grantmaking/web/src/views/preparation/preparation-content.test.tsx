import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Component, type ComponentProps, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { fromMinorUnits } from "@merit/money";
import { createQueryClient } from "@merit/query";
import type { PreparationData } from "@merit/rounds-web/contracts";
import { Toasts } from "@merit/ui/toast";

import type { RoundClosureData } from "../../contracts/pages";
import { GrantmakingMessagesProvider } from "../../messages";
import { FundingRoundPreview as FundingRoundView } from "../../testing/application-list-preview";
import { GrantmakingDrafts } from "../drafts";

class RouteErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    return this.state.error ? <p>Route error</p> : this.props.children;
  }
}

const setup = (props: Partial<ComponentProps<typeof FundingRoundView>> = {}) => {
  const data: PreparationData = {
    draftKey: "round",
    state: { revision: 1, managers: [], budgetHistory: [] },
    save: vi.fn(),
    delete: vi.fn<PreparationData["delete"]>().mockResolvedValue({ status: "ok" }),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
  };
  const onDeleted = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  render(
    <FundingRoundView
      round={roundView(makeRound())}
      preparation={{ data, onDeleted }}
      {...props}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={createQueryClient()}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>
              <RouteErrorBoundary>{children}</RouteErrorBoundary>
              <Toasts />
            </GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );
  return { data, onDeleted, user: userEvent.setup() };
};

it("keeps End round as the labelled action beside the empty round’s overflow menu", () => {
  setup({ closure: { read: vi.fn(), end: vi.fn(), confirmConditions: vi.fn(), refresh: vi.fn() } });
  expect(screen.getByRole("button", { name: "End round" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More actions" })).toHaveAttribute("data-icon-only");
});

it("removes closure actions when a save reveals the round already ended", async () => {
  const read = vi.fn<RoundClosureData["read"]>().mockResolvedValue({ status: "unavailable" });
  const { data, user } = setup({
    closure: { read, end: vi.fn(), confirmConditions: vi.fn(), refresh: vi.fn() },
  });
  vi.mocked(data.save).mockResolvedValue({ status: "invalid", error: "round_ended" });
  expect(screen.getByRole("button", { name: "End round" })).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Edit purpose" }));
  await user.type(await screen.findByRole("textbox", { name: "Purpose" }), "New purpose");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("This funding round has ended.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "End round" })).not.toBeInTheDocument();
  // The overview now reads how the round closed.
  expect(screen.getByRole("region", { name: "How the round closed" })).toBeVisible();
  expect(read).toHaveBeenCalledOnce();
});

const confirmDeletion = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete round" }));
  await user.click(screen.getByRole("button", { name: "Delete round" }));
};

it("confirms a committed deletion and leaves for the rounds without an in-between screen", async () => {
  const { data, onDeleted, user } = setup();
  await confirmDeletion(user);

  expect(await screen.findByRole("alertdialog", { name: "Round deleted" })).toBeVisible();
  await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(data.delete).toHaveBeenCalledOnce();
  expect(vi.mocked(data.delete).mock.calls[0]?.[0]).toBe(1);
  expect(data.refreshCurrent).not.toHaveBeenCalled();
});

it("hands a failed departure to the route's error handling without repeating deletion", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const { data, onDeleted, user } = setup();
  onDeleted.mockRejectedValueOnce(new Error("Navigation failed"));
  await confirmDeletion(user);

  expect(await screen.findByText("Route error")).toBeVisible();
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(data.delete).toHaveBeenCalledOnce();
  consoleError.mockRestore();
});

it("keeps a failed deletion available for retry without claiming the round was deleted", async () => {
  const { data, onDeleted, user } = setup();
  vi.mocked(data.delete).mockRejectedValueOnce(new Error("Offline"));
  await confirmDeletion(user);

  expect(screen.getByRole("dialog")).toHaveTextContent("We couldn’t confirm deletion");
  expect(screen.queryByText("Round deleted")).not.toBeInTheDocument();
  expect(onDeleted).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Delete round" }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
  expect(data.delete).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole("alertdialog", { name: "Round deleted" })).toBeVisible();
});

it("keeps round editing available while the add action follows Applications", async () => {
  const round = roundView(
    makeRound({
      budget: fromMinorUnits(6000000n),
      applications: [
        makeApplication({
          requested: fromMinorUnits(7400000n),
          managerRecommendation: {
            position: "Fund",
            allocation: fromMinorUnits(5200000n),
            reasoning: "Support the activities.",
          },
        }),
      ],
    }),
  );
  const { user } = setup({
    round,
    section: "applications",
    applicationAction: <button>Add application</button>,
  });

  expect(screen.getByRole("button", { name: "Add application" })).toBeVisible();

  for (const name of [/^Edit committee date:/, /^Edit budget:/, /^Assign manager:/]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }

  expect(screen.queryByRole("button", { name: "Edit criteria" })).not.toBeInTheDocument();

  const summary = within(screen.getByRole("region", { name: "Round summary" }));
  for (const amount of ["€74,000", "€52,000", "€8,000"]) {
    expect(summary.getByText(amount)).toBeVisible();
  }

  // The €60,000 budget is also the amount still available while nothing is committed.
  const sixty = within(
    screen.getByRole("complementary", { name: "Round properties" }),
  ).getAllByText("€60,000");
  expect(sixty).toHaveLength(2);
  for (const element of sixty) {
    expect(element).toBeVisible();
  }

  await user.click(screen.getByRole("tab", { name: "Overview" }));

  for (const name of [
    round.title,
    "Edit purpose",
    /^Edit committee date:/,
    /^Edit budget:/,
    /^Assign manager:/,
    "Edit criteria",
  ]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }

  expect(screen.queryByRole("button", { name: "Add application" })).not.toBeInTheDocument();
});
