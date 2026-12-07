import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vite-plus/test";

import type { Conversation } from "@merit/assistant/conversation";
import { MessagesProvider, type LocaleSettings } from "@merit/i18n";
import { createQueryClient } from "@merit/query";
import { mockViewport } from "@merit/test-support/ui/viewport";
import { compactQuery, pushQuery } from "@merit/ui/testing";

import {
  answeredConversation,
  applicationCitation,
  assistantAnswer,
  assistantFixture,
  assistantQuestion,
  offeredConversation,
} from "../../tests/assistant-fixture";
import { readyDemo } from "../../tests/demo-guide";
import { readDemo } from "../features/demo/data/server/demo.functions";
import { AssistantRequestError, type ConversationClient } from "../features/merit-ai/contracts";
import { MeritAiSetup } from "../features/merit-ai/merit-ai";
import { WorkspaceNavigationContext } from "../features/workspace/workspace-navigation";
import { grantWorkQueryKey } from "../shared/grant-work-query-key";
import { AppShell, type ShellContext, type ShellWorkspace } from "./app-shell";
import { webMessages } from "./messages";

vi.mock("../features/demo/data/server/demo.functions", () => ({
  readDemo: vi.fn(),
  startDemo: vi.fn(),
}));

const demo: ShellWorkspace = {
  id: "alder",
  name: "Alder Foundation",
  slug: "alder",
  kind: "demo",
  canWorkOnGrants: true,
  canViewTeam: false,
};
const standard: ShellWorkspace = { ...demo, kind: "standard", canViewTeam: true };

const workshopId = "k3m9p2x7t4wq";
const exampleHome = `/app/alder/applications/workshop-saturdays-${workshopId}`;

const show = async ({
  workspace = demo,
  path = exampleHome,
  open = false,
  client = assistantFixture(),
  queryClient = createQueryClient(),
  locale,
}: {
  workspace?: ShellWorkspace;
  path?: string;
  open?: boolean;
  client?: ConversationClient;
  queryClient?: ReturnType<typeof createQueryClient>;
  locale?: LocaleSettings;
} = {}) => {
  const current: ShellContext = { kind: "workspace", workspace };
  const root = createRootRoute({
    component: () => (
      <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
        <AppShell current={current}>
          <main id="main" tabIndex={-1}>
            <label>
              Notes
              <input />
            </label>
          </main>
        </AppShell>
      </WorkspaceNavigationContext>
    ),
  });

  const page = (routePath: string, title?: string) =>
    createRoute({ getParentRoute: () => root, path: routePath, loader: () => ({ title }) });

  const router = createRouter({
    routeTree: root.addChildren([
      page("/app/$workspaceSlug/applications/$applicationRef", "Workshop Saturdays"),
      page("/app/$workspaceSlug/applications/$other/second", "Boat repairs"),
      page("/app/$workspaceSlug/rounds"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultPendingMinMs: 0,
  });
  await router.load();
  render(
    <MeritAiSetup
      value={{
        connect: () => client,
        isInitiallyOpen: open,
      }}
    >
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MeritAiSetup>,
    {
      wrapper: ({ children }) => (
        <MessagesProvider messages={webMessages} locale={locale}>
          {children}
        </MessagesProvider>
      ),
    },
  );
  await waitFor(() => expect(document.getElementById("main")).not.toBeNull());
  return { router, user: userEvent.setup() };
};

let platform: MockInstance<() => string>;

beforeEach(() => {
  platform = vi.spyOn(window.navigator, "platform", "get");
  platform.mockReturnValue("Linux x86_64");
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        configured: true,
        enabled: true,
        provider: "Anthropic",
        model: "claude-haiku-5-5",
      }),
    ),
  );

  vi.mocked(readDemo).mockResolvedValue(readyDemo("alder"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pressJ = (init: KeyboardEventInit, target: Element = document.body) => {
  const event = new KeyboardEvent("keydown", {
    key: "j",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
};

/** The panel's scrolling content. */
const panel = () => screen.findByRole("region", { name: "Merit AI" });

/** The whole panel: its content and the footer below it, beside the page or as a sheet over it. */
const surface = () =>
  screen.findByRole(window.matchMedia(pushQuery).matches ? "complementary" : "dialog", {
    name: "Merit AI",
  });

const messageBox = async () =>
  within(await surface()).getByRole("textbox", { name: "Message to Merit AI" });

describe("availability", () => {
  it("offers Merit AI after Search in a demo workspace, with its shortcut", async () => {
    await show();
    const navigation = within(screen.getByRole("complementary")).getByRole("navigation");
    const button = within(navigation).getByRole("button", { name: "Ask Merit AI" });

    expect(button).toHaveTextContent("Ctrl J");
    expect(button).toHaveAttribute("aria-keyshortcuts", "Control+J");
    expect(
      within(navigation).getByRole("button", { name: "Search" }).compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows ⌘ J on Apple platforms", async () => {
    platform.mockReturnValue("MacIntel");
    await show();
    const button = screen.getByRole("button", { name: "Ask Merit AI" });

    expect(button).toHaveTextContent("⌘ J");
    expect(button).toHaveAttribute("aria-keyshortcuts", "Meta+J");
  });

  it("offers the same panel and shortcut to a standard workspace", async () => {
    await show({ workspace: standard });
    expect(screen.getByRole("button", { name: "Ask Merit AI" })).toBeVisible();
    expect(pressJ({ ctrlKey: true }).defaultPrevented).toBe(true);
    expect(await panel()).toBeVisible();
  });
});

describe("opening", () => {
  it("opens beside the page with focus in the message box and its description", async () => {
    const { user } = await show();
    await user.click(screen.getByRole("button", { name: "Ask Merit AI" }));

    await waitFor(async () => expect(await messageBox()).toHaveFocus());
    expect(await messageBox()).toHaveAccessibleDescription(
      "You can remove the attached page before sending.",
    );
    expect(await messageBox()).toHaveAttribute("placeholder", "Ask about this page");
    expect(screen.getByRole("log", { name: "Conversation with Merit AI" })).toBeVisible();
  });

  it("toggles with the shortcut from a text field and keeps the browser from using it", async () => {
    const { user } = await show();
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.click(notes);

    const opened = pressJ({ ctrlKey: true }, notes);

    expect(opened.defaultPrevented).toBe(true);
    await waitFor(async () => expect(await messageBox()).toHaveFocus());

    expect(pressJ({ ctrlKey: true }, await messageBox()).defaultPrevented).toBe(true);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Merit AI" })).toBeNull());
  });

  it.each([
    {
      name: "⌘J on Apple platforms",
      platform: "MacIntel",
      opens: { metaKey: true },
      ignores: { ctrlKey: true },
    },
    {
      name: "Ctrl+J elsewhere",
      platform: "Win32",
      opens: { ctrlKey: true },
      ignores: { metaKey: true },
    },
  ])("answers only $name", async ({ platform: value, opens, ignores }) => {
    platform.mockReturnValue(value);
    await show();

    expect(pressJ(ignores).defaultPrevented).toBe(false);
    expect(pressJ({ ...opens, shiftKey: true }).defaultPrevented).toBe(false);
    expect(pressJ({ ...opens, altKey: true }).defaultPrevented).toBe(false);
    expect(pressJ({ key: "l", ...opens }).defaultPrevented).toBe(false);
    expect(screen.queryByRole("region", { name: "Merit AI" })).not.toBeInTheDocument();

    expect(pressJ(opens).defaultPrevented).toBe(true);
    expect(await panel()).toBeVisible();
  });

  it("closes the compact navigation drawer before opening", async () => {
    mockViewport(compactQuery);
    const { user } = await show();
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(screen.getByRole("dialog", { name: "Main navigation" })).toBeVisible();

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Ask Merit AI" }),
    );

    expect(await panel()).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Main navigation" })).not.toBeInTheDocument();
  });

  it("stays open, with the conversation, as the person moves between pages", async () => {
    const { user, router } = await show({ open: true });
    await user.type(await messageBox(), "Who is the applicant?{Enter}");
    const announcement = within(await panel()).getByRole("status");
    await waitFor(() => expect(announcement).toHaveTextContent(assistantAnswer));

    await act(() =>
      router.navigate({ to: "/app/$workspaceSlug/rounds", params: { workspaceSlug: "alder" } }),
    );

    expect(await panel()).toBeVisible();
    const conversation = within(screen.getByRole("log", { name: "Conversation with Merit AI" }));
    expect(conversation.getByText("Who is the applicant?")).toBeVisible();
    expect(conversation.getByText(assistantAnswer)).toBeVisible();
  });
});

describe("the panel's width", () => {
  const resize = async (user: Awaited<ReturnType<typeof show>>["user"]) => {
    const separator = await screen.findByRole("separator", { name: "Resize Merit AI" });
    separator.focus();
    await user.keyboard("{ArrowLeft}");
    return separator;
  };

  it("is saved where the person resizes it and restored on the next visit", async () => {
    mockViewport(pushQuery);
    const first = await show({ open: true });
    const separator = await resize(first.user);
    expect(separator).toHaveAttribute("aria-valuenow", "464");

    document.body.innerHTML = "";
    await show({ open: true });

    expect(await screen.findByRole("separator", { name: "Resize Merit AI" })).toHaveAttribute(
      "aria-valuenow",
      "464",
    );
  });

  it("falls back to the default when storage cannot be read or written", async () => {
    mockViewport(pushQuery);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Blocked");
    });
    const { user } = await show({ open: true });

    const separator = await resize(user);

    expect(separator).toHaveAttribute("aria-valuenow", "464");
  });
});

describe("page context", () => {
  it("attaches the page's title as one removable chip until the page changes", async () => {
    const { user, router } = await show({ open: true });
    const body = within(await surface());
    expect(body.getByText("Workshop Saturdays")).toBeVisible();

    await user.click(
      body.getByRole("button", { name: "Remove Workshop Saturdays from the question" }),
    );

    expect(body.queryByText("Workshop Saturdays")).not.toBeInTheDocument();
    expect(
      body.queryByRole("button", { name: /What changed on this application/ }),
    ).not.toBeInTheDocument();

    await act(async () => {
      router.history.push("/app/alder/applications/other/second");
      await router.load();
    });

    expect(await body.findByText("Boat repairs")).toBeVisible();
  });

  it("shows no chip on pages without a record", async () => {
    await show({ open: true, path: "/app/alder/rounds" });
    const body = within(await surface());

    expect(body.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
    expect(
      body.queryByRole("button", { name: /What changed on this application/ }),
    ).not.toBeInTheDocument();
  });
});

describe("live conversation", () => {
  it("asks on first demo use and sends the original question only after consent", async () => {
    const client = assistantFixture();
    const change = vi.spyOn(client, "change");
    let enabled = false;
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      const cmd = JSON.parse(typeof init.body === "string" ? init.body : "") as { action: string };
      if (cmd.action === "set_consent") {
        enabled = true;
      }
      return Response.json({
        configured: true,
        enabled,
        provider: "Anthropic",
        model: "claude-haiku-5-5",
      });
    });
    vi.stubGlobal("fetch", fetch);
    const { user } = await show({ open: true, client });
    await user.type(await messageBox(), "What changed?{Enter}");
    const consent = await screen.findByRole("dialog", {
      name: "Enable Merit AI in this workspace?",
    });
    expect(change).not.toHaveBeenCalled();
    await user.click(within(consent).getByRole("button", { name: "Enable Merit AI" }));
    expect(await screen.findByText("What changed?")).toBeVisible();
    expect(change).toHaveBeenNthCalledWith(1, expect.any(String), {
      action: "start",
      message: "What changed?",
      page: exampleHome,
    });
    await user.type(await messageBox(), "What changed next?{Enter}");
    await waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(
      fetch.mock.calls.filter(([, init]) =>
        (typeof init.body === "string" ? init.body : "").includes("set_consent"),
      ),
    ).toHaveLength(1);
  });

  it.each([true, false])(
    "preserves the submitted chat while reopening during the settings check (enabled %s)",
    async (enabled) => {
      let finishSettings!: (value: Response) => void;
      const settings = new Promise<Response>((resolve) => {
        finishSettings = resolve;
      });
      const fetch = vi
        .fn()
        .mockReturnValueOnce(settings)
        .mockImplementation(async () =>
          Response.json({ configured: true, enabled: true, provider: "Anthropic", model: "haiku" }),
        );
      vi.stubGlobal("fetch", fetch);
      const original = answeredConversation();
      const client = assistantFixture(original);
      const resume = client.resume.bind(client);
      let finishRestore!: (value: Awaited<ReturnType<typeof resume>>) => void;
      const restore = new Promise<Awaited<ReturnType<typeof resume>>>((resolve) => {
        finishRestore = resolve;
      });
      vi.spyOn(client, "resume").mockImplementationOnce(resume).mockReturnValueOnce(restore);
      const change = vi.spyOn(client, "change");
      const { user } = await show({ open: true, client });
      await screen.findByText(assistantAnswer);
      await user.type(await messageBox(), "Pending check{Enter}");
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "Close Merit AI" }));
      await user.click(screen.getByRole("button", { name: "Ask Merit AI" }));
      await act(async () =>
        finishSettings(
          Response.json({
            configured: true,
            enabled,
            provider: "Anthropic",
            model: "haiku",
          }),
        ),
      );
      if (!enabled) {
        const dialog = await screen.findByRole("dialog", {
          name: "Enable Merit AI in this workspace?",
        });
        expect(change).not.toHaveBeenCalled();
        await user.click(within(dialog).getByRole("button", { name: "Enable Merit AI" }));
      }
      await waitFor(() =>
        expect(change).toHaveBeenCalledExactlyOnceWith(original.id, {
          action: "start",
          message: "Pending check",
          page: exampleHome,
        }),
      );
      await act(async () => finishRestore(null));
      expect(await screen.findByText("Pending check", { selector: "p" })).toBeVisible();
      expect(await messageBox()).toHaveValue("");
    },
  );

  it("returns a cancelled consent request to the draft for a later send", async () => {
    const client = assistantFixture();
    const change = vi.spyOn(client, "change");
    const settings = { configured: true, provider: "Anthropic", model: "haiku" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(async () => Response.json({ ...settings, enabled: false }))
        .mockImplementation(async () => Response.json({ ...settings, enabled: true })),
    );
    const { user } = await show({ open: true, client });
    await user.type(await messageBox(), "Try again{Enter}");
    const dialog = await screen.findByRole("dialog", {
      name: "Enable Merit AI in this workspace?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(change).not.toHaveBeenCalled();
    expect(await messageBox()).toHaveValue("Try again");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Try again", { selector: "p" })).toBeVisible();
  });

  it("sends a free-form question and the attached path, then opens the cited evidence", async () => {
    const client = assistantFixture();
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });
    await user.click(await screen.findByRole("button", { name: assistantQuestion }));
    expect(await screen.findByText(assistantAnswer)).toBeVisible();
    expect(change).toHaveBeenCalledWith(expect.any(String), {
      action: "start",
      message: assistantQuestion,
      page: exampleHome,
    });
    await user.click(screen.getByRole("button", { name: "E1 · Workshop Saturdays" }));
    expect(await screen.findByText("€22,000")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Back to conversation" }));
    expect(screen.getByText(assistantAnswer)).toBeVisible();
  });

  it("counts a message's characters after trimming before sending", async () => {
    const client = assistantFixture();
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });
    const input = await messageBox();
    const send = screen.getByRole("button", { name: "Send message" });
    const limit = "x".repeat(16_000);

    fireEvent.change(input, { target: { value: ` ${limit}x ` } });
    expect(send).toBeDisabled();
    fireEvent.change(input, { target: { value: ` ${limit} ` } });
    expect(send).toBeEnabled();
    await user.click(send);

    expect(await screen.findByText(assistantAnswer)).toBeVisible();
    expect(change).toHaveBeenCalledWith(expect.any(String), {
      action: "start",
      message: limit,
      page: exampleHome,
    });
  });

  it("sends the next question without a detached page", async () => {
    const client = assistantFixture();
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });
    await user.click(
      screen.getByRole("button", { name: "Remove Workshop Saturdays from the question" }),
    );
    await user.type(await messageBox(), "Who needs review?{Enter}");
    await screen.findByText(assistantAnswer);
    expect(change).toHaveBeenCalledWith(expect.any(String), {
      action: "start",
      message: "Who needs review?",
      page: undefined,
    });
  });

  it.each([
    ["Approve selected", "approve"],
    ["Decline all", "decline"],
  ] as const)("records the server's preview ID for %s", async (label, action) => {
    const client = assistantFixture(offeredConversation());
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });
    expect(await screen.findByText("Send a reviewer invitation by email.")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: label }));
    expect(change).toHaveBeenCalledWith(
      expect.any(String),
      action === "approve"
        ? { action, previewId: "offer", actionIds: ["invitation"] }
        : { action, previewId: "offer" },
    );
    expect(await screen.findByText(action === "approve" ? "Completed" : "Declined")).toBeVisible();
  });

  it("retries a failed action by its own ID within the proposal", async () => {
    const conversation = offeredConversation(undefined, {
      status: "failed",
      actionStatus: "failed",
      canRetry: true,
    });
    const client = assistantFixture(conversation);
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });

    const proposal = within(await screen.findByRole("region", { name: "Invite reviewer" }));
    await user.click(proposal.getByRole("button", { name: "Retry action" }));

    expect(change).toHaveBeenCalledExactlyOnceWith(conversation.id, {
      action: "retry",
      previewId: "offer",
      actionId: "invitation",
    });
  });

  it.each([
    ["stopped", "waiting"],
    ["failed", "waiting"],
    ["awaiting_approval", "failed"],
  ] as const)(
    "hides approval controls for a %s chat with a %s action",
    async (status, actionStatus) => {
      const client = assistantFixture(offeredConversation(undefined, { status, actionStatus }));
      await show({ open: true, client });
      const proposal = within(await screen.findByRole("region", { name: "Invite reviewer" }));

      expect(proposal.queryByRole("button", { name: "Approve selected" })).not.toBeInTheDocument();
      expect(proposal.queryByRole("button", { name: "Decline all" })).not.toBeInTheDocument();
    },
  );

  it("stops a conversation while a proposal awaits approval", async () => {
    const conversation = offeredConversation();
    const client = assistantFixture(conversation);
    const change = vi.spyOn(client, "change");
    const { user } = await show({ open: true, client });

    await user.click(await within(await panel()).findByRole("button", { name: "Stop" }));

    expect(change).toHaveBeenCalledExactlyOnceWith(conversation.id, { action: "stop" });
  });

  it.each(["awaiting_approval", "running"] as const)(
    "keeps a composer draft unsent while the conversation is %s",
    async (status) => {
      const conversation =
        status === "running" ? { ...answeredConversation(), status } : offeredConversation();
      const client = assistantFixture(conversation);
      const change = vi.spyOn(client, "change");
      const { user } = await show({ open: true, client });
      await screen.findByText(assistantAnswer);
      const input = await messageBox();

      await user.type(input, "Follow-up question{Enter}");

      if (status === "awaiting_approval") {
        expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
      } else {
        expect(screen.queryByRole("button", { name: "Send message" })).not.toBeInTheDocument();
      }
      expect(input).toHaveValue("Follow-up question");
      expect(change).not.toHaveBeenCalled();
    },
  );

  it("explains simulated delivery when the proposal marks it", async () => {
    const client = assistantFixture(
      offeredConversation({ deliveryMode: "simulated", effects: ["Contact Maya Thompson."] }),
    );
    await show({ open: true, client });
    expect(await screen.findByText("Demo email delivery is simulated.")).toBeVisible();
  });

  it("keeps invitation wording from implying simulated delivery", async () => {
    const client = assistantFixture(offeredConversation());
    await show({ open: true, client });
    expect(await screen.findByText("Send a reviewer invitation by email.")).toBeVisible();
    expect(screen.queryByText("Demo email delivery is simulated.")).not.toBeInTheDocument();
  });

  it.each(["live", "reopened"] as const)(
    "refreshes existing grant-work cache entries after a %s successful action",
    async (mode) => {
      const queries = createQueryClient();
      const key = [...grantWorkQueryKey("alder"), "application", "workshop"];
      queries.setQueryData(key, { title: "Before the change" });
      const conversation = offeredConversation();
      if (mode === "reopened") {
        conversation.status = "completed";
        for (const group of conversation.groups) {
          for (const action of group.actions) {
            action.status = "succeeded";
          }
        }
      }
      const { user } = await show({
        open: true,
        client: assistantFixture(conversation),
        queryClient: queries,
      });
      if (mode === "live") {
        const approve = await screen.findByRole("button", { name: "Approve selected" });
        expect(queries.getQueryState(key)?.isInvalidated).toBe(false);
        await user.click(approve);
      }
      await waitFor(() => expect(queries.getQueryState(key)?.isInvalidated).toBe(true));
    },
  );

  it.each(["request error", "saved conversation"])(
    "shows the restart time from a %s in the app locale and viewer's time zone",
    async (source) => {
      const resolved = new Intl.DateTimeFormat().resolvedOptions();
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
        ...resolved,
        timeZone: "America/Los_Angeles",
      });
      const retryAt = "2026-12-03T02:30:00Z";
      const conversation = answeredConversation();
      const client = assistantFixture(conversation);
      const open = vi.spyOn(client, "open");
      if (source === "request error") {
        open.mockRejectedValueOnce(new AssistantRequestError("rate_limited", "budget", retryAt));
      } else {
        open.mockResolvedValueOnce({
          ...conversation,
          status: "failed",
          failure: { kind: "limit", retryAt },
        });
      }

      await show({ client, open: true, locale: { language: "en", formatLocale: "en-CA" } });

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Merit AI has reached its shared limit. Live requests can resume from Dec 2, 2026, 06:30 p.m. onward. The prepared AI reviews on each application are still available.",
      );
    },
  );

  it("keeps the demo's prepared-review sentence out of a standard workspace's limit notice", async () => {
    const client = assistantFixture(answeredConversation());
    vi.spyOn(client, "open").mockRejectedValueOnce(
      new AssistantRequestError("rate_limited", "budget", "2026-12-02T23:30:00Z"),
    );

    await show({ client, open: true, workspace: standard });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Merit AI has reached its shared limit. Live requests can resume from",
    );
    expect(alert).not.toHaveTextContent("prepared AI reviews");
  });

  it("returns to the selected saved chat when reopening after an evidence error", async () => {
    const newest = answeredConversation();
    const older: Conversation = {
      ...newest,
      id: "older-chat",
      messages: [
        { role: "user", text: "Older question" },
        { role: "assistant", text: "Older answer", citations: [applicationCitation] },
      ],
    };
    const saved = [newest, older];
    const client = assistantFixture();
    client.resume = async () => newest.id;
    client.list = async () =>
      saved.map((chat, index) => ({
        id: chat.id,
        revision: chat.revision,
        status: chat.status,
        title: chat.messages[0]?.text ?? null,
        updatedAt: new Date(Date.now() - index * 1000).toISOString(),
      }));
    client.open = async (id) => {
      const match = saved.find((chat) => chat.id === id);
      if (!match) {
        throw new Error("Unknown conversation");
      }
      return match;
    };
    vi.spyOn(client, "evidence").mockRejectedValueOnce(new Error("Disconnected"));
    const { user } = await show({ open: true, client });
    expect(await screen.findByText(assistantAnswer)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText(assistantAnswer)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Recent chats" }));
    await user.click(await screen.findByRole("button", { name: "Older question" }));
    expect(await screen.findByText("Older answer")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "E1 · Workshop Saturdays" }));
    saved[1] = {
      ...older,
      revision: older.revision + 1,
      messages: [{ role: "assistant", text: "Updated older answer", citations: [] }],
    };
    await user.click(await screen.findByRole("button", { name: "Reopen chat" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reopen chat" })).toBeNull());
    expect(await screen.findByText("Updated older answer")).toBeVisible();
  });

  it("shows a committed send and clears its draft after the panel reopens during submission", async () => {
    const client = assistantFixture(answeredConversation());
    let finish!: () => void;
    const pending = new Promise<void>((done) => {
      finish = done;
    });
    const send = client.change.bind(client);
    const change = vi.spyOn(client, "change").mockImplementation(async (id, command) => {
      await pending;
      return send(id, command);
    });
    const { user } = await show({ open: true, client });
    await screen.findByText(assistantAnswer);
    await user.type(await messageBox(), "Pending question{Enter}");
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "Close Merit AI" }));
    await user.click(screen.getByRole("button", { name: "Ask Merit AI" }));
    await act(async () => finish());
    expect(await screen.findByText("Pending question", { selector: "p" })).toBeVisible();
    expect(await messageBox()).toHaveValue("");
  });

  it("keeps a newer running turn when an earlier Stop response arrives", async () => {
    const running: Conversation = { ...answeredConversation(), status: "running" };
    const client = assistantFixture(running);
    let finish!: (chat: Conversation) => void;
    const response = new Promise<Conversation>((done) => {
      finish = done;
    });
    const change = vi.spyOn(client, "change").mockReturnValue(response);
    let publish!: (chat: Conversation) => void;
    const watch = client.watch.bind(client);
    client.watch = (id, signal, next) => {
      publish = next;
      return watch(id, signal, next);
    };
    const { user } = await show({ open: true, client });
    await user.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    await act(async () =>
      publish({
        ...running,
        revision: 4,
        messages: [...running.messages, { role: "user", text: "Restarted turn" }],
      }),
    );
    expect(screen.getByText("Restarted turn")).toBeVisible();
    await act(async () => finish({ ...running, revision: 3, status: "stopped" }));
    expect(screen.getByText("Restarted turn")).toBeVisible();
    expect(screen.getByText("Working…")).toBeVisible();
  });
});

it("shows a committed delivery settling while its chat stays stopped", async () => {
  const waiting = offeredConversation();
  waiting.status = "stopped";
  waiting.pendingDelivery = true;
  waiting.groups[0]!.actions[0]!.status = "stopped";
  const stream = vi.fn<ConversationClient["watch"]>().mockResolvedValue(undefined);
  await show({ open: true, client: assistantFixture(waiting, stream) });
  const group = await screen.findByRole("region", { name: "Invite reviewer" });
  expect(within(group).getByText("Stopped")).toBeVisible();
  await waitFor(() => expect(stream).toHaveBeenCalledOnce());
  const sent = structuredClone(waiting);
  delete sent.pendingDelivery;
  sent.revision++;
  sent.groups[0]!.actions[0]!.status = "succeeded";
  await act(async () => stream.mock.lastCall![2](sent));
  expect(within(group).getByText("Completed")).toBeVisible();
  expect(screen.getByText("This conversation was stopped.")).toBeVisible();
  expect(stream.mock.lastCall![1].aborted).toBe(true);
});

it("keeps earlier answer paragraphs in place when the worker extends an answer", async () => {
  const started = offeredConversation();
  started.status = "running";
  started.groups = [];
  const question = { role: "user" as const, text: assistantQuestion };
  started.messages = [question, { role: "assistant", text: "First paragraph.", citations: [] }];
  const stream = vi.fn<ConversationClient["watch"]>().mockResolvedValue(undefined);
  const { user } = await show({ open: true, client: assistantFixture(started, stream) });
  const first = await screen.findByText("First paragraph.");
  await waitFor(() => expect(stream).toHaveBeenCalled());
  const publish = stream.mock.lastCall![2];
  await act(async () =>
    publish({
      ...started,
      revision: started.revision + 1,
      status: "completed",
      messages: [
        question,
        {
          role: "assistant",
          text: "First paragraph, continued.\n\nSecond paragraph.",
          citations: [],
        },
      ],
    }),
  );
  expect(screen.getByText("First paragraph, continued.")).toBe(first);
  expect(first).toBeVisible();
  expect(screen.getByText("Second paragraph.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  await user.click(await screen.findByRole("button", { name: assistantQuestion }));
  expect(await screen.findByText("Second paragraph.")).toBeVisible();
});

describe("conversation focus", () => {
  it("keeps focus in the page when a settings check completes after the person moves", async () => {
    mockViewport(pushQuery);
    let resolveSettings!: (value: Response) => void;
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise<Response>((resolve) => {
          resolveSettings = resolve;
        }),
    );
    const { user } = await show({ open: true });
    await user.click(await screen.findByRole("button", { name: assistantQuestion }));
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.click(notes);
    await act(async () =>
      resolveSettings(
        Response.json({ configured: true, enabled: true, provider: "Anthropic", model: "fixture" }),
      ),
    );
    await screen.findByText(assistantAnswer);
    expect(notes).toHaveFocus();
  });

  it("hides the composer while choosing a saved chat", async () => {
    const { user } = await show({ open: true });
    await user.type(await messageBox(), "Keep this draft");
    screen.getByRole("button", { name: "Recent chats" }).focus();
    await user.keyboard("{Enter}");
    const back = await screen.findByRole("button", { name: "Back to conversation" });
    expect(back).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "Message to Merit AI" })).toBeNull();
    await user.keyboard("{Enter}");
    const composer = await messageBox();
    expect(composer).toHaveValue("Keep this draft");
    expect(composer).toHaveFocus();
  });

  it("moves focus to the first recent chat and then back to the composer", async () => {
    const client = assistantFixture(answeredConversation());
    const [first] = await client.list();
    const { user } = await show({
      open: true,
      client: {
        ...client,
        list: async () => [first!, { ...first!, id: "older-chat", title: "Older chat" }],
      },
    });
    await screen.findByText(assistantAnswer);
    screen.getByRole("button", { name: "Recent chats" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: assistantQuestion })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await messageBox()).toHaveFocus();
  });

  it("keeps focus in the page when recent chats finish loading after the person moves", async () => {
    mockViewport(pushQuery);
    let finishLoading!: () => void;

    const list: ConversationClient["list"] = () =>
      new Promise((resolve) => {
        finishLoading = () => resolve([]);
      });

    const { user } = await show({ open: true, client: { ...assistantFixture(), list } });
    const recent = screen.getByRole("button", { name: "Recent chats" });
    await waitFor(() => expect(recent).toBeEnabled());
    recent.focus();
    await user.keyboard("{Enter}");
    expect(recent).toBeDisabled();
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.click(notes);
    await act(async () => finishLoading());
    await screen.findByRole("button", { name: "Back to conversation" });
    expect(notes).toHaveFocus();
  });

  it("moves focus into evidence and returns it to the citation that opened it", async () => {
    const { user } = await show({ open: true, client: assistantFixture(offeredConversation()) });
    const label = "E1 · Workshop Saturdays";
    await user.click(await screen.findByRole("button", { name: label }));
    const back = await screen.findByRole("button", { name: "Back to conversation" });
    expect(back).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: label })).toHaveFocus();
  });

  it("focuses the group outcome after a partial approval", async () => {
    const initial = offeredConversation();
    const [group] = initial.groups;
    const second = structuredClone(group!.actions[0]!);
    second.id = "second";
    second.preview.targets[0]!.label = "Second application";
    group!.actions.push(second);
    const { user } = await show({ open: true, client: assistantFixture(initial) });
    await user.click(await screen.findByRole("checkbox", { name: "Second application" }));
    await user.click(screen.getByRole("button", { name: "Approve selected" }));
    const outcome = screen.getByRole("region", { name: "Invite reviewer" });
    await waitFor(() => expect(outcome).toHaveFocus());
    expect(outcome).toHaveAccessibleDescription("Completed Declined");
  });
});
