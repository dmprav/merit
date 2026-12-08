import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement, useEffect, useState, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { mockViewport } from "@merit/test-support/ui/viewport";

import { ActionMenu } from "../../components/action-menu/action-menu";
import { Button } from "../../components/button/button";
import { PopoverDialog } from "../../components/dialog/dialog";
import { compactQuery, pushQuery } from "../../foundations/viewport";
import { ApplicationNavigationRow } from "./application-navigation";
import {
  ApplicationAccount,
  ApplicationContext,
  ApplicationContextOption,
  ApplicationNavigationButton,
  ApplicationShell,
  useCloseNavigation,
} from "./application-shell";

let updateViewport: ReturnType<typeof mockViewport>;
beforeEach(() => {
  updateViewport = mockViewport(compactQuery);
  document.documentElement.removeAttribute("style");
});

const shell = (
  <ApplicationShell
    brand={<a href="/">merit</a>}
    contextLabel="Alder Foundation"
    identity={<p>Alder Foundation</p>}
    navigation={
      <>
        <a href="#main">Funding rounds</a>
        <a href="#main">Contacts</a>
        <ApplicationNavigationButton icon="search" label="Search" onPress={() => {}} />
      </>
    }
    navigationLabel="Main navigation"
    skipLabel="Skip to content"
    openNavigationLabel="Open navigation"
    closeNavigationLabel="Close navigation"
    footer={<p>Dana Reed</p>}
    utility={<Button>Demo guide</Button>}
  >
    <main id="main" tabIndex={-1}>
      <h1>Grant work</h1>
    </main>
  </ApplicationShell>
);

it("opens mobile navigation, dismisses with Escape and restores focus", async () => {
  const user = userEvent.setup();
  render(shell);

  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();

  const trigger = screen.getByRole("button", { name: "Open navigation" });
  await user.click(trigger);
  const drawer = screen.getByRole("dialog", { name: "Main navigation" });

  expect(within(drawer).getByRole("link", { name: "Funding rounds" })).toBeVisible();
  expect(within(drawer).getByText("Dana Reed")).toBeVisible();

  await user.keyboard("{Escape}");

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("puts the compact utility in the header without adding a copy to the drawer", async () => {
  const user = userEvent.setup();
  render(shell);

  const utility = within(screen.getByRole("banner")).getByRole("button", { name: "Demo guide" });
  expect(utility).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Open navigation" }));

  expect(screen.getByRole("dialog", { name: "Main navigation" })).toBeVisible();
  expect(screen.getAllByText("Demo guide", { selector: "button" })).toEqual([utility]);
});

it("closes after navigation and places focus in the work", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  await user.click(screen.getByRole("link", { name: "Funding rounds" }));

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

const shellAt = (locationKey: string) => (
  <ApplicationShell
    brand={<a href="/">merit</a>}
    contextLabel="Alder Foundation"
    identity={
      <ApplicationContext name="Alder Foundation" label="Switch workspace">
        <a href="#birch">
          <ApplicationContextOption name="Birch Foundation" />
        </a>
      </ApplicationContext>
    }
    navigation={<a href="#main">Funding rounds</a>}
    navigationLabel="Main navigation"
    skipLabel="Skip to content"
    openNavigationLabel="Open navigation"
    closeNavigationLabel="Close navigation"
    locationKey={locationKey}
  >
    <main id="main" tabIndex={-1}>
      <h1>Grant work</h1>
    </main>
  </ApplicationShell>
);

it("hides drawer navigation from assistive technology while the workspace switcher is open", async () => {
  const user = userEvent.setup();
  render(shellAt("/a"));
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  const drawer = screen.getByRole("dialog", { name: "Main navigation" });
  const navigation = within(drawer).getByRole("navigation", { name: "Main navigation" });

  await user.click(
    within(drawer).getByRole("button", { name: "Alder Foundation: Switch workspace" }),
  );

  expect(screen.getByRole("dialog", { name: "Switch workspace" })).toBeVisible();
  expect(navigation).toBeInTheDocument();
  expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
});

it.each([
  ["the navigation drawer", true, "Open navigation", "Main navigation"],
  ["the workspace switcher", false, "Alder Foundation: Switch workspace", "Switch workspace"],
])(
  "closes %s when the location changes without a link click",
  async (_, isCompact, opener, name) => {
    changeViewport({ compact: isCompact });
    const user = userEvent.setup();
    const { rerender } = render(shellAt("/a"));
    await user.click(screen.getByRole("button", { name: opener }));
    expect(screen.getByRole("dialog", { name })).toBeVisible();

    rerender(shellAt("/b"));

    expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  },
);

const SearchAction = ({ onSearch }: { onSearch: () => void }) => {
  const closeNavigation = useCloseNavigation();
  return (
    <Button
      onPress={() => {
        closeNavigation();
        onSearch();
      }}
    >
      Search
    </Button>
  );
};

it("lets a navigation action close the drawer before it opens something over the page", async () => {
  const user = userEvent.setup();
  const onSearch = vi.fn();
  render(
    <ApplicationShell
      brand={<a href="/">merit</a>}
      contextLabel="Alder Foundation"
      navigation={<SearchAction onSearch={onSearch} />}
      navigationLabel="Main navigation"
      skipLabel="Skip to content"
      openNavigationLabel="Open navigation"
      closeNavigationLabel="Close navigation"
    >
      <main id="main" tabIndex={-1}>
        <h1>Grant work</h1>
      </main>
    </ApplicationShell>,
  );
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  await user.click(screen.getByRole("button", { name: "Search" }));

  expect(onSearch).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "Main navigation" })).not.toBeInTheDocument();
});

it("releases the modal when resizing to desktop", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  changeViewport({ compact: false });

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(within(screen.getByRole("complementary")).getByRole("navigation")).toBeVisible();
});

it("switches with keyboard links and restores the trigger on Escape", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(
    <ApplicationContext name="Alder Foundation" label="Switch workspace">
      <a href="#alder" aria-current="true">
        <ApplicationContextOption name="Alder Foundation" />
      </a>
      <a href="#birch">
        <ApplicationContextOption name="Birch Foundation" />
      </a>
    </ApplicationContext>,
  );
  const trigger = screen.getByRole("button", { name: "Alder Foundation: Switch workspace" });
  await user.tab();
  await user.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog", { name: "Switch workspace" });
  const current = within(dialog).getByRole("link", { name: "Alder Foundation" });

  expect(current).toHaveAttribute("aria-current", "true");
  await user.tab();
  await waitFor(() => expect(current).toHaveFocus());
  await user.keyboard("{Escape}");

  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.keyboard("{Enter}");
  await user.tab();
  await user.tab();

  expect(screen.getByRole("link", { name: "Birch Foundation" })).toHaveFocus();

  await user.keyboard("{Enter}");

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps the switcher open when a workspace opens in another tab", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(
    <ApplicationContext name="Alder Foundation" label="Switch workspace">
      <a href="#birch">
        <ApplicationContextOption name="Birch Foundation" />
      </a>
    </ApplicationContext>,
  );
  await user.click(screen.getByRole("button", { name: "Alder Foundation: Switch workspace" }));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("link", { name: "Birch Foundation" }));
  await user.keyboard("{/Control}");

  expect(screen.getByRole("dialog", { name: "Switch workspace" })).toBeVisible();
});

it("shows sign-out progress and allows retry after failure", async () => {
  const user = userEvent.setup();
  let reject!: (reason: Error) => void;
  const run = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue(undefined);
  render(
    <ApplicationAccount
      name="Dana Reed"
      loadingLabel="Loading account"
      menuLabel="Account menu"
      signOut={{
        label: "Sign out",
        pendingLabel: "Signing out",
        errorMessage: "Sign out failed. Try again.",
        run,
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Dana Reed: Account menu" }));
  await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

  expect(screen.getByRole("button", { name: "Dana Reed: Account menu" })).toHaveAttribute(
    "data-pending",
  );

  await act(async () => reject(new Error("offline")));

  expect(screen.getByRole("alert")).toHaveTextContent("Sign out failed");

  await user.click(screen.getByRole("button", { name: "Dana Reed: Account menu" }));
  await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

  await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps demo and local identities static without offering a false sign-out action", () => {
  render(
    <ApplicationAccount name="Dana Reed" loadingLabel="Loading account" menuLabel="Account menu" />,
  );

  expect(screen.getByText("Dana Reed")).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

const changeViewport = (changes: { compact?: boolean; wide?: boolean }) =>
  act(() => updateViewport({ [compactQuery]: changes.compact, [pushQuery]: changes.wide }));

const blurBeforeViewportUpdates = (control: HTMLElement, compact: boolean) => {
  // CSS can hide and blur the focused control before the shell receives the media change.
  const matchMedia = window.matchMedia;
  const media = vi
    .spyOn(window, "matchMedia")
    .mockImplementationOnce((query) => Object.assign(matchMedia(query), { matches: compact }));
  control.blur();
  media.mockRestore();
};

it("focuses the matching sidebar link when widening removes the open drawer", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  const drawer = screen.getByRole("dialog", { name: "Main navigation" });
  within(drawer).getByRole("link", { name: "Contacts" }).focus();

  changeViewport({ compact: false });

  expect(drawer).not.toBeInTheDocument();
  const navigation = screen.getByRole("navigation", { name: "Main navigation" });
  await waitFor(() =>
    expect(within(navigation).getByRole("link", { name: "Contacts" })).toHaveFocus(),
  );
});

it("focuses main when widening removes the focused drawer close button", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  screen.getByRole("button", { name: "Close navigation" }).focus();

  changeViewport({ compact: false });

  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

it("focuses the matching sidebar button when widening removes the open drawer", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  screen.getByRole("button", { name: "Search" }).focus();

  changeViewport({ compact: false });

  await waitFor(() => expect(screen.getByRole("button", { name: "Search" })).toHaveFocus());
});

it.each([false, true])(
  "uses the pin row destination before matching a repeated action label (ambiguous: %s)",
  async (ambiguous) => {
    const user = userEvent.setup();
    render(
      cloneElement(shell, {
        navigation: (
          <ul>
            {["first", "second"].map((round) => (
              <ApplicationNavigationRow
                key={round}
                reorderKey={round}
                action={<Button aria-label="Unpin Garden Project">Unpin</Button>}
              >
                <a href={ambiguous ? "/shared" : `/${round}`}>Garden Project, {round} round</a>
              </ApplicationNavigationRow>
            ))}
          </ul>
        ),
      }),
    );
    await user.click(screen.getByRole("button", { name: "Open navigation" }));

    const secondAction = () =>
      within(screen.getAllByRole("listitem")[1]!).getByRole("button", {
        name: "Unpin Garden Project",
      });

    secondAction().focus();

    changeViewport({ compact: false });

    await waitFor(() =>
      expect(ambiguous ? screen.getByRole("main") : secondAction()).toHaveFocus(),
    );
  },
);

const switcherName = "Alder Foundation: Switch workspace";

it.each([false, true])(
  "focuses the sidebar trigger when widening removes the drawer switcher (option focused: %s)",
  async (focusOption) => {
    const user = userEvent.setup();
    render(shellAt("/a"));
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const drawer = screen.getByRole("dialog", { name: "Main navigation" });
    const trigger = within(drawer).getByRole("button", { name: switcherName });
    trigger.focus();
    if (focusOption) {
      await user.keyboard("{Enter}");
      await user.tab();
      expect(screen.getByRole("link", { name: "Birch Foundation" })).toHaveFocus();
    }

    changeViewport({ compact: false });

    expect(drawer).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Switch workspace" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: switcherName })).toHaveFocus());
  },
);

it.each([false, true])(
  "focuses main when narrowing removes the switcher with the drawer closed (option focused: %s)",
  async (focusOption) => {
    changeViewport({ compact: false });
    const user = userEvent.setup();
    render(shellAt("/a"));
    const trigger = screen.getByRole("button", { name: switcherName });
    trigger.focus();
    if (focusOption) {
      await user.keyboard("{Enter}");
      await user.tab();
      expect(screen.getByRole("link", { name: "Birch Foundation" })).toHaveFocus();
    }

    changeViewport({ compact: true });

    expect(screen.queryByRole("dialog", { name: "Switch workspace" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  },
);

it("focuses main when narrowing removes the focused account menu item", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(
    cloneElement(shell, {
      footer: (
        <ApplicationAccount
          name="Dana Reed"
          loadingLabel="Loading account"
          menuLabel="Account menu"
          signOut={{
            label: "Sign out",
            pendingLabel: "Signing out",
            errorMessage: "Sign out failed",
            run: vi.fn().mockResolvedValue(undefined),
          }}
        />
      ),
    }),
  );
  screen.getByRole("button", { name: "Dana Reed: Account menu" }).focus();
  await user.keyboard("{Enter}");
  const signOut = screen.getByRole("menuitem", { name: "Sign out" });
  expect(signOut).toHaveFocus();

  changeViewport({ compact: true });

  expect(signOut).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

it.each(["Search", "Open navigation"])(
  "focuses main when resizing removes %s without a visible counterpart",
  async (name) => {
    const isCompact = name === "Open navigation";
    changeViewport({ compact: isCompact });
    render(shell);
    screen.getByRole("button", { name }).focus();

    changeViewport({ compact: !isCompact });

    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  },
);

it.each([
  { compact: false, blurBeforeRemoval: false },
  { compact: true, blurBeforeRemoval: false },
  { compact: true, blurBeforeRemoval: true },
])(
  "keeps focus on the utility when resizing (from compact: $compact, blur before removal: $blurBeforeRemoval)",
  async ({ compact, blurBeforeRemoval }) => {
    changeViewport({ compact });
    render(shell);
    const utility = screen.getByRole("button", { name: "Demo guide" });
    utility.focus();

    if (blurBeforeRemoval) {
      blurBeforeViewportUpdates(utility, !compact);
    }
    changeViewport({ compact: !compact });

    expect(utility).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Demo guide" })).toHaveFocus());
  },
);

it.each([false, true])(
  "restores the focused chapter in a remounted utility dialog (from compact: %s)",
  async (compact) => {
    changeViewport({ compact });
    render(
      cloneElement(shell, {
        utility: (
          <PopoverDialog title="Demo guide" isOpen trigger={<Button>Demo guide</Button>}>
            <a href="/chapter">What changed</a>
          </PopoverDialog>
        ),
      }),
    );
    const chapter = screen.getByRole("link", { name: "What changed" });
    chapter.focus();

    changeViewport({ compact: !compact });

    expect(chapter).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("link", { name: "What changed" })).toHaveFocus());
  },
);

it.each([false, true])(
  "focuses main without opening the drawer when narrowing removes a sidebar link (blur before removal: %s)",
  async (blurBeforeRemoval) => {
    changeViewport({ compact: false });
    render(shell);
    const link = screen.getByRole("link", { name: "Funding rounds" });
    link.focus();

    if (blurBeforeRemoval) {
      blurBeforeViewportUpdates(link, true);
    }
    changeViewport({ compact: true });

    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
    expect(screen.getByRole("button", { name: "Open navigation" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  },
);

it("keeps focus outside navigation when the viewport crosses the compact breakpoint", async () => {
  render(shell);
  const skipLink = screen.getByRole("link", { name: "Skip to content" });
  skipLink.focus();

  changeViewport({ compact: false });
  changeViewport({ compact: true });

  await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  expect(skipLink).toHaveFocus();
});

const Companion = ({
  onWidthChange,
  onClose,
  width,
  panelContent,
  panelFooter,
  openerGone = false,
}: {
  onWidthChange?: (width: number) => void;
  onClose?: () => void;
  width?: number;
  panelContent?: ReactNode;
  panelFooter?: ReactNode;
  openerGone?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [showOpener, setShowOpener] = useState(true);
  // Stands in for a caller-owned toggle shortcut that closes the panel from anywhere on the page.
  useEffect(() => {
    const closeFromPage = (event: KeyboardEvent) => {
      if (event.key === "F2") {
        setOpen(false);
      }
    };

    document.addEventListener("keydown", closeFromPage);
    return () => document.removeEventListener("keydown", closeFromPage);
  }, []);
  return (
    <ApplicationShell
      brand={<a href="/">merit</a>}
      contextLabel="Alder Foundation"
      navigation={<a href="#main">Funding rounds</a>}
      navigationLabel="Main navigation"
      skipLabel="Skip to content"
      openNavigationLabel="Open navigation"
      closeNavigationLabel="Close navigation"
      companion={{
        label: "Assistant",
        isOpen: open,
        onClose: () => {
          onClose?.();
          setOpen(false);
        },
        closeLabel: "Close assistant",
        resizeLabel: "Resize assistant",
        width,
        onWidthChange,
        children: panelContent ?? <button type="button">Ask</button>,
        footer: panelFooter,
      }}
    >
      <main id="main" tabIndex={-1}>
        <h1>Grant work</h1>
        <input aria-label="Page note" />
        {showOpener && (
          <button
            type="button"
            onClick={() => {
              setOpen(true);
              if (openerGone) {
                setShowOpener(false);
              }
            }}
          >
            Open assistant
          </button>
        )}
      </main>
    </ApplicationShell>
  );
};

it("renders no companion region without a companion panel or while it is closed", () => {
  changeViewport({ compact: false, wide: true });
  render(<Companion />);

  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(document.documentElement.style.getPropertyValue("--companion-width")).toBe("");
});

it("pushes the page aside with a labelled region on wide screens", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const panel = screen.getByRole("complementary", { name: "Assistant" });

  expect(within(panel).getByRole("heading", { name: "Assistant" })).toBeVisible();
  expect(within(panel).getByRole("button", { name: "Ask" })).toBeVisible();
  expect(screen.getByRole("main")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(document.documentElement.style.getPropertyValue("--companion-width")).toBe("448px");

  await user.click(within(panel).getByRole("button", { name: "Close assistant" }));

  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  expect(document.documentElement.style.getPropertyValue("--companion-width")).toBe("");
});

it.each([
  ["a labelled region on wide screens", true],
  ["a modal sheet on compact screens", false],
])("keeps the footer outside the scrolling body in %s", async (_, isWide) => {
  changeViewport({ compact: !isWide, wide: isWide });
  const user = userEvent.setup();
  render(<Companion panelFooter={<button type="button">Pinned</button>} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const panel = await screen.findByRole(isWide ? "complementary" : "dialog", { name: "Assistant" });
  const body = within(panel).getByRole("region", { name: "Assistant" });

  expect(within(panel).getByRole("button", { name: "Pinned" })).toBeVisible();
  expect(body).toContainElement(within(panel).getByRole("button", { name: "Ask" }));
  expect(body).not.toContainElement(within(panel).getByRole("button", { name: "Pinned" }));
});

it("moves focus into the panel, then back to its opener", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion />);
  const opener = screen.getByRole("button", { name: "Open assistant" });
  await user.click(opener);

  await waitFor(() =>
    expect(screen.getByRole("complementary", { name: "Assistant" })).toHaveFocus(),
  );

  await user.click(screen.getByRole("button", { name: "Close assistant" }));

  await waitFor(() => expect(opener).toHaveFocus());
});

it("makes the pushed panel's content reachable by keyboard so it can scroll", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));

  const body = within(screen.getByRole("complementary", { name: "Assistant" })).getByRole(
    "region",
    { name: "Assistant" },
  );

  expect(body).toHaveAttribute("tabindex", "0");
});

it.each([
  ["active composition", { isComposing: true }],
  ["Safari composition cancellation", { isComposing: false, keyCode: 229 }],
])("keeps the pushed panel open when Escape handles %s", async (_scenario, composition) => {
  changeViewport({ compact: false, wide: true });
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(<Companion onClose={onClose} panelContent={<input aria-label="Message" />} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const message = screen.getByRole("textbox", { name: "Message" });

  fireEvent.keyDown(message, { key: "Escape", ...composition });

  expect(onClose).not.toHaveBeenCalled();

  fireEvent.keyDown(message, { key: "Escape" });

  expect(onClose).toHaveBeenCalledOnce();
});

it("focuses the element the caller marks instead of the panel", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(
    <Companion
      panelContent={
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- The test checks that the panel honours the caller's autoFocus mark.
        <input aria-label="Message" autoFocus />
      }
    />,
  );
  await user.click(screen.getByRole("button", { name: "Open assistant" }));

  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

it("closes on Escape inside the panel and returns focus to the opener", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion />);
  const opener = screen.getByRole("button", { name: "Open assistant" });
  await user.click(opener);
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await user.keyboard("{Escape}");

  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  await waitFor(() => expect(opener).toHaveFocus());
});

it("returns focus to the main content when the opener is gone", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion openerGone />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  await user.click(screen.getByRole("button", { name: "Close assistant" }));

  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

it("leaves focus in a page field when the caller closes the panel", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const field = screen.getByRole("textbox", { name: "Page note" });
  await user.click(field);
  await user.keyboard("{F2}");

  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

  expect(field).toHaveFocus();
});

it("lets an open menu in the panel use Escape before the panel does", async () => {
  changeViewport({ compact: false, wide: true });
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <Companion
      onClose={onClose}
      panelContent={
        <ActionMenu
          label="Conversation actions"
          trigger={<Button>Actions</Button>}
          items={[{ id: "clear", label: "Clear conversation" }]}
          onAction={() => {}}
        />
      }
    />,
  );
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  await user.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menu")).toBeVisible();
  await user.keyboard("{Escape}");

  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("complementary", { name: "Assistant" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Actions" })).toHaveFocus());

  await user.keyboard("{Escape}");

  expect(onClose).toHaveBeenCalledOnce();
});

it("resizes from the separator with the keyboard between 400 and 560 pixels", async () => {
  changeViewport({ compact: false, wide: true });
  const onWidthChange = vi.fn();
  const user = userEvent.setup();
  render(<Companion onWidthChange={onWidthChange} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const separator = screen.getByRole("separator", { name: "Resize assistant" });

  expect(separator).toHaveAttribute("aria-valuenow", "448");
  expect(separator).toHaveAttribute("aria-valuemin", "400");
  expect(separator).toHaveAttribute("aria-valuemax", "560");

  separator.focus();
  await user.keyboard("{ArrowLeft}");

  expect(separator).toHaveAttribute("aria-valuenow", "464");
  expect(onWidthChange).toHaveBeenLastCalledWith(464);
  expect(document.documentElement.style.getPropertyValue("--companion-width")).toBe("464px");

  await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}");

  expect(separator).toHaveAttribute("aria-valuenow", "400");

  await user.keyboard("{ArrowRight}");

  expect(onWidthChange).toHaveBeenCalledTimes(5);

  await user.keyboard("{End}");

  expect(separator).toHaveAttribute("aria-valuenow", "560");

  await user.keyboard("{ArrowLeft}");

  expect(onWidthChange).toHaveBeenCalledTimes(6);
  expect(onWidthChange).toHaveBeenLastCalledWith(560);

  await user.keyboard("{Home}");

  expect(separator).toHaveAttribute("aria-valuenow", "400");
});

it("starts at the width the caller gives, kept within the limits", async () => {
  changeViewport({ compact: false, wide: true });
  const user = userEvent.setup();
  render(<Companion width={900} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));

  expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "560");
});

it("resizes by dragging the separator and reports the width when the pointer is released", async () => {
  changeViewport({ compact: false, wide: true });
  const onWidthChange = vi.fn();
  const user = userEvent.setup();
  render(<Companion onWidthChange={onWidthChange} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const separator = screen.getByRole("separator");

  await user.pointer([
    { keys: "[MouseLeft>]", target: separator, coords: { clientX: 1000 } },
    { coords: { clientX: 940 } },
  ]);

  expect(separator).toHaveAttribute("aria-valuenow", "508");
  expect(onWidthChange).not.toHaveBeenCalled();

  await user.pointer([{ coords: { clientX: 500 } }]);

  expect(separator).toHaveAttribute("aria-valuenow", "560");

  await user.pointer([{ keys: "[/MouseLeft]" }]);

  expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(560);
});

it("commits the width a key set during a drag when the pointer is released", async () => {
  changeViewport({ compact: false, wide: true });
  const onWidthChange = vi.fn();
  const user = userEvent.setup();
  render(<Companion onWidthChange={onWidthChange} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const separator = screen.getByRole("separator");

  await user.pointer([
    { keys: "[MouseLeft>]", target: separator, coords: { clientX: 1000 } },
    { coords: { clientX: 940 } },
  ]);
  await user.keyboard("{ArrowLeft}");

  expect(separator).toHaveAttribute("aria-valuenow", "524");

  await user.pointer([{ keys: "[/MouseLeft]" }]);

  expect(onWidthChange).toHaveBeenLastCalledWith(524);
});

it("toggles between the default and widest width when the separator is pressed without dragging", async () => {
  changeViewport({ compact: false, wide: true });
  const onWidthChange = vi.fn();
  const user = userEvent.setup();
  render(<Companion onWidthChange={onWidthChange} />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const separator = screen.getByRole("separator");

  await user.click(separator);

  expect(separator).toHaveAttribute("aria-valuenow", "560");
  expect(onWidthChange).toHaveBeenLastCalledWith(560);

  await user.click(separator);

  expect(separator).toHaveAttribute("aria-valuenow", "448");
  expect(onWidthChange).toHaveBeenLastCalledWith(448);
  expect(onWidthChange).toHaveBeenCalledTimes(2);
});

it("opens as a modal sheet on narrower screens, without resizing", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(<Companion />);
  const opener = screen.getByRole("button", { name: "Open assistant" });
  await user.click(opener);
  const sheet = screen.getByRole("dialog", { name: "Assistant" });

  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  expect(within(sheet).getByRole("button", { name: "Close assistant" })).toBeVisible();
  expect(document.documentElement.style.getPropertyValue("--companion-width")).toBe("");

  await user.keyboard("{Escape}");

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(opener).toHaveFocus());
});

it("closes the modal sheet from its Close button and by clicking outside it", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(<Companion />);
  const opener = screen.getByRole("button", { name: "Open assistant" });
  await user.click(opener);
  await user.click(screen.getByRole("button", { name: "Close assistant" }));

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(opener).toHaveFocus());

  await user.click(opener);
  await user.click(document.body);

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps focus inside the modal sheet", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(<Companion />);
  await user.click(screen.getByRole("button", { name: "Open assistant" }));
  const sheet = screen.getByRole("dialog", { name: "Assistant" });
  await user.tab();
  await user.tab();
  await user.tab();

  expect(sheet.contains(document.activeElement)).toBe(true);
  expect(screen.queryByRole("main")).not.toBeInTheDocument();
});

it("keeps the panel open and changes its presentation when crossing 1400 pixels", async () => {
  changeViewport({ compact: false });
  const user = userEvent.setup();
  render(<Companion />);
  const opener = screen.getByRole("button", { name: "Open assistant" });
  await user.click(opener);

  expect(screen.getByRole("dialog", { name: "Assistant" })).toBeVisible();

  changeViewport({ wide: true });

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const panel = screen.getByRole("complementary", { name: "Assistant" });
  expect(panel).toBeVisible();
  await waitFor(() => expect(panel).toHaveFocus());

  changeViewport({ wide: false });

  const sheet = screen.getByRole("dialog", { name: "Assistant" });
  expect(screen.queryByRole("complementary", { name: "Assistant" })).not.toBeInTheDocument();
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));

  await user.keyboard("{Escape}");

  await waitFor(() => expect(opener).toHaveFocus());
});
