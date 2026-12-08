import { screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { demoGuideChapterIds } from "@merit/grantmaking/api";

import { demoGuide, readyDemo } from "../../../tests/demo-guide";
import { renderWithRouter } from "../../../tests/render-with-router";
import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { readDemo, startDemo } from "./data/server/demo.functions";
import { DemoGuidance, DemoTools } from "./demo-tools";

vi.mock("./data/server/demo.functions", () => ({
  readDemo: vi.fn(),
  startDemo: vi.fn(),
}));

const workspace = {
  id: "example",
  slug: "demo-example",
  name: "Alder Foundation",
  kind: "demo" as const,
  demoExpiresAt: "2027-01-26T03:00:00.000Z",
  canWorkOnGrants: true,
  canViewTeam: true,
};

const ready = readyDemo(workspace.slug);

const chapters = {
  whatChanged: {
    link: "What changed",
    href: "/app/demo-example/applications/workshop-example?tab=reviews",
    sentence:
      "The request rose from €18,000 to €22,000 when the free venue fell through. Sam’s review still assesses version 1.",
  },
  citedAiReading: {
    link: "A cited AI reading",
    href: "/app/demo-example/applications/ride-example?tab=reviews",
    sentence:
      "The prepared AI review quotes the application for each claim. Compare it with Sam and Jules, who disagree.",
  },
  commitWithinBudget: {
    link: "Commit within budget",
    href: "/app/demo-example/applications/choir-example?tab=reviews",
    sentence:
      "Harbour Choir asks for €30,000, and its reviewers suggest less. Neighbour Table already commits €24,000. Try a recommendation and watch the budget preview.",
  },
  seeTheTrail: {
    link: "See the trail",
    href: "/app/demo-example/activity",
    sentence:
      "Every prepared change keeps its author and date: the budget cut, the revised criteria and the amended Neighbour Table decision with its reason.",
  },
  howLastRoundClosed: {
    link: "How last round closed",
    href: "/app/demo-example/rounds/ended-round-example",
    sentence:
      "Last year’s round committed €26,000 of €40,000. One deferred application was funded once its signed lease arrived.",
  },
};

beforeEach(() => {
  vi.mocked(readDemo).mockReset().mockResolvedValue(ready);
  vi.mocked(startDemo).mockReset().mockResolvedValue(ready);
});

const openGuide = async () => {
  const { user } = await renderWithRouter(
    <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
      <DemoGuidance>
        <DemoTools workspace={workspace} />
      </DemoGuidance>
    </WorkspaceNavigationContext>,
    "/app/demo-example/rounds",
  );
  await user.click(await screen.findByRole("button", { name: "Demo guide" }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Demo guide" }) };
};

it("shows the demo expiry date and time in the viewer's time zone", async () => {
  const resolved = new Intl.DateTimeFormat().resolvedOptions();
  using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  zone.mockReturnValue({ ...resolved, timeZone: "America/Los_Angeles" });

  const { dialog } = await openGuide();

  expect(within(dialog).getByText("Demo expires 25 Jan 2027, 19:00")).toBeVisible();
});

it("opens each chapter in display order with its sentence and the meeting date", async () => {
  const { dialog } = await openGuide();
  const list = await within(dialog).findByRole("list");

  // A chapter the guide gains must be described here too.
  expect(demoGuideChapterIds).toEqual(Object.keys(chapters));

  expect(within(dialog).getByText(/You’re preparing funding recommendations/)).toBeVisible();
  expect(within(dialog).getByRole("heading", { name: "Before the committee meets" })).toBeVisible();
  expect(
    within(dialog).getByText(
      "Dana Reed prepared this round and is now on leave, so you’re taking it to the committee on 26 January 2027.",
    ),
  ).toBeVisible();
  expect(within(list).getAllByRole("listitem")).toHaveLength(demoGuideChapterIds.length);
  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(demoGuideChapterIds.map((id) => chapters[id].link));
  for (const id of demoGuideChapterIds) {
    expect(within(list).getByRole("link", { name: chapters[id].link })).toHaveAttribute(
      "href",
      chapters[id].href,
    );
    expect(within(list).getByText(chapters[id].sentence)).toBeVisible();
  }
  expect(within(dialog).queryByText(/Some example records are no longer available/)).toBeNull();
});

it("keeps a missing chapter's sentence without its link and offers the rounds once", async () => {
  vi.mocked(readDemo).mockResolvedValue(
    readyDemo(workspace.slug, demoGuide({ missing: ["citedAiReading"] })),
  );
  const { dialog } = await openGuide();
  const list = await within(dialog).findByRole("list");

  expect(within(list).getByText(chapters.citedAiReading.sentence)).toBeVisible();
  expect(within(list).getByText(chapters.citedAiReading.link)).toBeVisible();
  expect(within(list).queryByRole("link", { name: chapters.citedAiReading.link })).toBeNull();
  expect(within(list).getByRole("link", { name: chapters.whatChanged.link })).toBeVisible();
  expect(within(list).getByRole("link", { name: chapters.commitWithinBudget.link })).toBeVisible();
  expect(within(dialog).getAllByText(/Some example records are no longer available/)).toHaveLength(
    1,
  );
  expect(within(dialog).getByRole("link", { name: "Explore funding rounds" })).toHaveAttribute(
    "href",
    "/app/demo-example/rounds",
  );
});

it("leaves every chapter unlinked when no example record resolves", async () => {
  vi.mocked(readDemo).mockResolvedValue(
    readyDemo(workspace.slug, demoGuide({ missing: demoGuideChapterIds, meetingDate: null })),
  );
  const { dialog } = await openGuide();
  const list = await within(dialog).findByRole("list");

  expect(within(list).queryAllByRole("link")).toEqual([]);
  for (const id of demoGuideChapterIds) {
    expect(within(list).getByText(chapters[id].link)).toBeVisible();
    expect(within(list).getByText(chapters[id].sentence)).toBeVisible();
  }
  expect(
    within(dialog).getByText(
      "Dana Reed prepared this round and is now on leave, so you’re taking it to the committee.",
    ),
  ).toBeVisible();
  expect(within(dialog).getByRole("link", { name: "Explore funding rounds" })).toBeVisible();
});

it("recovers the chapters after a failed readDemo call", async () => {
  vi.mocked(readDemo).mockResolvedValueOnce({ status: "unavailable" }).mockResolvedValueOnce(ready);
  const { user, dialog } = await openGuide();

  expect(await within(dialog).findByRole("status")).toHaveTextContent(
    "We couldn’t load the suggested tasks",
  );
  expect(within(dialog).queryByRole("list")).toBeNull();
  expect(within(dialog).getByRole("button", { name: "Reset demo" })).toBeEnabled();

  await user.click(within(dialog).getByRole("button", { name: "Try again" }));

  expect(
    await within(dialog).findByRole("link", { name: chapters.whatChanged.link }),
  ).toBeVisible();
});
