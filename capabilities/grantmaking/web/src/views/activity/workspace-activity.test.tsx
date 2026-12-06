import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { ActivityEntry } from "@merit/grantmaking/api";
import { formatTimestamp } from "@merit/i18n/format";
import { Toasts } from "@merit/ui/toast";

import { GrantmakingMessagesProvider } from "../../messages";
import { WorkspaceActivity } from "./workspace-activity";

const entry = (id: number, overrides: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: `00000000-0000-4000-a000-${String(id).padStart(12, "0")}`,
  recordedAt: "2027-01-20T12:00:00.000Z",
  actor: "Dana Reed",
  provenance: { interface: "web" },
  action: "application.created",
  subject: {
    type: "application",
    id: "b8q3w5j7c2df",
    revision: 0,
    name: null,
    roundId: null,
    applicationId: "b8q3w5j7c2df",
  },
  reason: null,
  record: { kind: "application", id: "b8q3w5j7c2df", title: "Workshop Saturdays" },
  ...overrides,
});

const show = (props: Partial<ComponentProps<typeof WorkspaceActivity>> = {}) => {
  const onFiltersChange = vi.fn();
  const onShowMore = vi.fn();

  const view = (overrides: Partial<ComponentProps<typeof WorkspaceActivity>> = {}) => (
    <WorkspaceActivity
      entries={[entry(1)]}
      people={[{ id: "dana", name: "Dana Reed" }]}
      rounds={[{ id: "k7m2p9x4n6rt", title: "Local Connections 2027" }]}
      filters={{ roundId: "", personId: "" }}
      onFiltersChange={onFiltersChange}
      hasMore={false}
      onShowMore={onShowMore}
      renderRecordLink={(record, label) => <a href={`/${record.kind}/${record.id}`}>{label}</a>}
      {...props}
      {...overrides}
    />
  );

  const result = render(view(), {
    wrapper: ({ children }) => (
      <GrantmakingMessagesProvider>
        {children}
        <Toasts />
      </GrantmakingMessagesProvider>
    ),
  });
  return {
    onFiltersChange,
    onShowMore,
    rerender: (overrides: Partial<ComponentProps<typeof WorkspaceActivity>>) =>
      result.rerender(view(overrides)),
  };
};

it("keeps the record a native link and the time machine-readable on the entry line", () => {
  show({
    entries: [
      entry(1, {
        action: "round.budget_changed",
        provenance: { interface: "mcp", clientId: "grant-assistant" },
        record: { kind: "round", id: "k7m2p9x4n6rt", title: "Local Connections 2027" },
        subject: { ...entry(1).subject, type: "round", revision: 4 },
      }),
    ],
  });

  const row = within(screen.getByRole("listitem"));
  expect(row.getByText(formatTimestamp("2027-01-20T12:00:00.000Z", "en-GB"))).toHaveAttribute(
    "datetime",
    "2027-01-20T12:00:00.000Z",
  );
  expect(row.getByText("Recorded by Dana Reed")).toBeVisible();
  // Like every history, the list names an MCP client beside the actor.
  expect(row.getByText("via MCP client grant-assistant")).toBeVisible();
  const link = row.getByRole("link", { name: "Local Connections 2027" });
  expect(link).toHaveAttribute("href", "/round/k7m2p9x4n6rt");
  expect(link.closest("button")).toBeNull();
  // Nothing here is missing from the line, so there is nothing to expand.
  expect(row.queryByRole("button")).not.toBeInTheDocument();
});

it("offers no Details for a web entry with no reason and an available record", () => {
  // A live record still carries its remembered name; that alone must not offer Details.
  show({ entries: [entry(1, { subject: { ...entry(1).subject, name: "Workshop Saturdays" } })] });

  const row = within(screen.getByRole("listitem"));
  expect(row.queryByRole("button")).not.toBeInTheDocument();
  expect(row.queryByText("Details")).not.toBeInTheDocument();
  expect(row.queryByText("No longer available")).not.toBeInTheDocument();
});

it("expands the reason in place without repeating what the line shows", async () => {
  show({
    entries: [
      entry(1, {
        action: "application.withdraw",
        reason: "Funded through the parks partnership.",
      }),
    ],
  });

  const row = within(screen.getByRole("listitem"));
  const trigger = row.getByRole("button", {
    name: "Details: Application withdrawn, Workshop Saturdays",
  });
  expect(trigger).toHaveTextContent("Details");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(row.getByText("Funded through the parks partnership.")).not.toBeVisible();
  const user = userEvent.setup();
  trigger.focus();
  await user.keyboard("{Enter}");

  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const details = within(row.getByRole("group"));
  expect(details.getByText("Reason")).toBeVisible();
  expect(details.getByText("Funded through the parks partnership.")).toBeVisible();
  for (const repeated of ["Record", "Person", "Recorded at", "Source"]) {
    expect(details.queryByText(repeated)).not.toBeInTheDocument();
  }
  expect(details.queryByRole("link")).not.toBeInTheDocument();
  expect(row.getAllByRole("link", { name: "Workshop Saturdays" })).toHaveLength(1);
});

it("shows an unrecorded source only in the details", async () => {
  show({ entries: [entry(1, { provenance: null })] });

  const row = within(screen.getByRole("listitem"));
  // Collapsed, the only copy is inside the hidden details, not on the line.
  expect(row.getByText("Interface not recorded")).not.toBeVisible();
  await userEvent.click(row.getByRole("button", { name: /^Details:/ }));
  const details = within(row.getByRole("group"));
  expect(details.getByText("Source")).toBeVisible();
  expect(row.getAllByText("Interface not recorded")).toHaveLength(1);
  expect(details.getByText("Interface not recorded")).toBeVisible();
  expect(details.queryByText("Reason")).not.toBeInTheDocument();
});

it("does not repeat an MCP client the line already names", async () => {
  show({
    entries: [
      entry(1, {
        action: "decision.amended",
        reason: "Moved with the committee.",
        provenance: { interface: "mcp", clientId: "grant-assistant" },
      }),
    ],
  });

  const row = within(screen.getByRole("listitem"));
  await userEvent.click(row.getByRole("button", { name: /^Details:/ }));
  expect(row.getAllByText("via MCP client grant-assistant")).toHaveLength(1);
  expect(within(row.getByRole("group")).getByText("Moved with the committee.")).toBeVisible();
});

it("marks a missing record on the line, and in the details when a name was remembered", async () => {
  show({
    entries: [
      entry(1, {
        actor: null,
        action: "widget.polished",
        record: null,
        subject: { ...entry(1).subject, name: null },
      }),
      entry(2, {
        action: "application.deleted",
        record: null,
        subject: { ...entry(2).subject, name: "Former project title" },
      }),
    ],
  });

  expect(screen.getByText("Recorded by Name not recorded")).toBeVisible();
  expect(screen.getByText("Changed")).toBeVisible();
  const [unnamed, named] = screen.getAllByRole("listitem").map((row) => within(row));
  expect(unnamed!.getByText("No longer available")).toBeVisible();
  expect(unnamed!.queryByRole("button")).not.toBeInTheDocument();
  expect(unnamed!.queryByRole("link")).not.toBeInTheDocument();

  expect(named!.getByText("Former project title", { selector: "h2 *" })).toBeVisible();
  expect(named!.queryByRole("link")).not.toBeInTheDocument();
  await userEvent.click(named!.getByRole("button", { name: /^Details: Application deleted/ }));
  const details = within(named!.getByRole("group"));
  expect(details.getByText("Record")).toBeVisible();
  expect(details.getByText("Former project title")).toBeVisible();
  expect(details.getByText("No longer available")).toBeVisible();
  expect(details.queryByRole("link")).not.toBeInTheDocument();
});

it("discloses the full recorded reason in place and independently per entry", async () => {
  const reason =
    "The applicant found other funding.\nThe revised partnership will continue independently.";
  show({
    entries: [
      entry(1, { action: "application.withdraw", reason }),
      entry(2, { action: "application.reinstate", reason: "The applicant returned." }),
    ],
  });

  const user = userEvent.setup();
  const [first, second] = screen.getAllByRole("listitem").map((row) => within(row));
  const trigger = first!.getByRole("button", { name: /^Details: Application withdrawn/ });
  expect(first!.getByText(/The applicant found other funding/)).not.toBeVisible();
  await user.click(trigger);
  const details = within(first!.getByRole("group"));
  expect(details.getByText(/The applicant found other funding/).textContent).toBe(reason);
  expect(second!.getByText("The applicant returned.")).not.toBeVisible();
  await user.click(second!.getByRole("button", { name: /^Details: Application reinstated/ }));
  expect(within(second!.getByRole("group")).getByText("The applicant returned.")).toBeVisible();
  expect(trigger).toHaveAttribute("aria-expanded", "true");
});

it("keeps an expanded entry open and its trigger stable while older entries arrive", async () => {
  const withReason = entry(1, { action: "application.withdraw", reason: "Funded elsewhere." });
  const { rerender } = show({ entries: [withReason] });
  const trigger = screen.getByRole("button", { name: /^Details:/ });
  await userEvent.click(trigger);
  rerender({
    entries: [withReason, entry(2, { action: "application.reinstate", reason: "Returned." })],
  });
  expect(screen.getByRole("button", { name: /^Details:/, expanded: true })).toBe(trigger);
  const [first, second] = screen.getAllByRole("listitem").map((row) => within(row));
  expect(first!.getByText("Funded elsewhere.")).toBeVisible();
  expect(second!.getByRole("button", { name: /^Details:/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("labels every action the workspace records", () => {
  const actions = [
    "application.created",
    "application.material_changed",
    "application.summary_changed",
    "application.contact_changed",
    "application_working_revision.started",
    "application_working_revision.updated",
    "application_working_revision.discarded",
    "application.marked_ready",
    "application.revision_recorded",
    "application.correction_recorded",
    "application.deleted",
    "application.withdraw",
    "application.reinstate",
    "round.created",
    "round.budget_changed",
    "round.criteria_changed",
    "round.manager_changed",
    "round.deleted",
    "round.details_changed",
    "assessment.recorded",
    "assessment.submitted",
    "assessment.corrected",
    "assessment.amended",
    "recommendation.recorded",
    "ai_review.recorded",
    "review_request.created",
    "review_request.cancelled",
    "review_assignment.invited",
    "review_assignment.invitation_renewed",
    "review_assignment.accepted",
    "review_assignment.declined",
    "review_assignment.withdrawn",
    "review_assignment.conflict_reported",
    "review_assignment.conflict_cleared",
    "review_assignment.access_ended",
    "review_assignment.reinstated",
  ];
  show({ entries: actions.map((action, index) => entry(index + 1, { action })) });

  expect(screen.queryByText("Changed")).not.toBeInTheDocument();
  expect(new Set(screen.getAllByRole("listitem").map((row) => row.textContent)).size).toBe(
    actions.length,
  );
});

it("explains an empty workspace without offering to clear filters", () => {
  show({ entries: [] });

  expect(screen.getByText("No activity yet.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
});

it("explains a filter without matches and clears both filters", async () => {
  const user = userEvent.setup();
  const { onFiltersChange } = show({
    entries: [],
    filters: { roundId: "k7m2p9x4n6rt", personId: "dana" },
  });

  expect(screen.getByText("No activity matches these filters.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: "Clear filters" }));

  expect(onFiltersChange).toHaveBeenCalledWith({ roundId: "", personId: "" });
});

it("changes the round and person filters independently", async () => {
  const user = userEvent.setup();
  const { onFiltersChange } = show({ filters: { roundId: "", personId: "dana" } });

  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: /All rounds/ }));
  await user.click(screen.getByRole("option", { name: "Local Connections 2027" }));
  expect(onFiltersChange).toHaveBeenLastCalledWith({ roundId: "k7m2p9x4n6rt", personId: "dana" });

  await user.click(screen.getByRole("button", { name: "Person Dana Reed" }));
  await user.click(screen.getByRole("option", { name: "All people" }));
  expect(onFiltersChange).toHaveBeenLastCalledWith({ roundId: "", personId: "" });
});

it("offers older activity only when more remains", async () => {
  const user = userEvent.setup();
  const { onShowMore } = show({ hasMore: true });

  await user.click(screen.getByRole("button", { name: "Show older activity" }));
  expect(onShowMore).toHaveBeenCalledOnce();
});

it("offers no older activity once every entry is shown", () => {
  show({ hasMore: false });

  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show older activity" })).not.toBeInTheDocument();
});

it("announces refreshed activity and disables older activity until it settles", () => {
  show({ status: "refreshing", hasMore: true });

  expect(screen.getByText("Loading activity…")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Show older activity/ })).toBeDisabled();
});

it("announces older activity loading and marks its button pending", () => {
  show({ status: "loadingMore", hasMore: true });

  expect(screen.getByText("Loading activity…")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Show older activity/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

it("keeps entries visible and offers a retry after a failure", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();
  const { rerender } = show({ status: "failed", hasMore: true, onRetry });

  const failure = screen.getByRole("alertdialog", { name: "Activity could not be loaded." });
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show older activity" })).not.toBeInTheDocument();
  await user.click(within(failure).getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  rerender({ status: "refreshing" });
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(screen.getAllByRole("status").some((s) => s.textContent === "Loading activity…")).toBe(
    true,
  );
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toBeVisible();
  rerender({ status: "ready" });
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show older activity" })).toBeVisible();
});

afterEach(() => vi.unstubAllGlobals());

const observePages = () => {
  const observers: {
    callback: IntersectionObserverCallback;
    disconnect: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        observers.push({ callback, disconnect: this.disconnect });
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  return {
    observers,
    intersect: (isIntersecting = true, index = observers.length - 1) =>
      act(() => {
        observers[index]!.callback(
          [{ isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      }),
  };
};

it("loads near the end once per page and reconnects after entries arrive", () => {
  const observer = observePages();
  const { onShowMore, rerender } = show({ hasMore: true });
  observer.intersect(false);
  expect(onShowMore).not.toHaveBeenCalled();
  observer.intersect();
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledTimes(1);
  rerender({ status: "loadingMore" });
  expect(observer.observers[0]!.disconnect).toHaveBeenCalled();
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledTimes(1);
  rerender({ entries: [entry(1), entry(2)], status: "ready" });
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledTimes(2);
  rerender({ hasMore: false });
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledTimes(2);
});

it.each(["automatic", "manual"])(
  "resumes %s paging after leaving a cancelled request and returning to the same entries",
  async (mode) => {
    const observer = observePages();
    const filters = { roundId: "k7m2p9x4n6rt", personId: "dana" };
    const { onShowMore, rerender } = show({ hasMore: true, filters });
    observer.intersect();
    rerender({ status: "loadingMore" });
    rerender({ filters: { roundId: "", personId: "" }, status: "refreshing" });
    rerender({ filters: { roundId: "", personId: "" }, status: "ready" });
    expect(onShowMore).toHaveBeenCalledOnce();
    rerender({ filters, status: "ready" });

    if (mode === "automatic") {
      observer.intersect();
      observer.intersect();
    } else {
      const user = userEvent.setup();
      const button = screen.getByRole("button", { name: "Show older activity" });
      await user.click(button);
      await user.click(button);
    }

    expect(onShowMore).toHaveBeenCalledTimes(2);
  },
);

it.each(["refreshing", "loadingMore", "failed"] as const)("does not observe while %s", (status) => {
  const observer = observePages();
  show({ status, hasMore: true });
  expect(observer.observers).toHaveLength(0);
});

it("stops automatic loading after failure and resumes only after a retry delivers entries", async () => {
  const observer = observePages();
  const onRetry = vi.fn();
  const { onShowMore, rerender } = show({ hasMore: true, onRetry });
  observer.intersect();
  rerender({ status: "failed" });
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledOnce();
  const failure = screen.getByRole("alertdialog", { name: "Activity could not be loaded." });
  await userEvent.setup().click(within(failure).getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  rerender({ status: "ready", entries: [entry(1), entry(2)] });
  observer.intersect();
  expect(onShowMore).toHaveBeenCalledTimes(2);
});

it("keeps manual loading available without IntersectionObserver and prevents repeated requests", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const { onShowMore } = show({ hasMore: true });
  const user = userEvent.setup();
  const button = screen.getByRole("button", { name: "Show older activity" });
  button.focus();
  await user.keyboard("{Enter}{Enter}");
  expect(onShowMore).toHaveBeenCalledOnce();
});

it("removes each active filter independently from the toolbar", async () => {
  const { onFiltersChange } = show({ filters: { roundId: "k7m2p9x4n6rt", personId: "dana" } });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Remove round filter/ }));
  expect(onFiltersChange).toHaveBeenLastCalledWith({ roundId: "", personId: "dana" });
  await user.click(screen.getByRole("button", { name: /Remove person filter/ }));
  expect(onFiltersChange).toHaveBeenLastCalledWith({ roundId: "k7m2p9x4n6rt", personId: "" });
});

it("announces initial loading without calling the workspace empty", () => {
  show({ entries: [], status: "refreshing" });
  expect(screen.getByRole("status")).toHaveTextContent("Loading activity…");
  expect(screen.queryByText("No activity yet.")).not.toBeInTheDocument();
});
