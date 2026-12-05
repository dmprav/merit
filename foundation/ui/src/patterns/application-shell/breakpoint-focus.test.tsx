import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vite-plus/test";

import { ApplicationShell } from "./application-shell";

// Evidence for the scout: crossing the 600 pixel breakpoint unmounts the focused navigation
// (the drawer when widening, the sidebar when narrowing) and leaves focus on the body.
let compact = true;
let listeners: (() => void)[] = [];
beforeEach(() => {
  compact = true;
  listeners = [];
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 600px)" && compact,
      media: query,
      addEventListener: (_: string, listener: () => void) => {
        listeners.push(listener);
      },
      removeEventListener: (_: string, listener: () => void) => {
        listeners = listeners.filter((value) => value !== listener);
      },
      addListener: () => {},
      removeListener: () => {},
    }),
  });
});

const changeViewport = (next: { compact: boolean }) =>
  act(() => {
    compact = next.compact;
    for (const listener of listeners) {
      listener();
    }
  });

const shell = (
  <ApplicationShell
    brand={<a href="/">merit</a>}
    contextLabel="Alder Foundation"
    navigation={<a href="/rounds">Funding rounds</a>}
    navigationLabel="Main navigation"
    skipLabel="Skip to content"
    openNavigationLabel="Open navigation"
    closeNavigationLabel="Close navigation"
  >
    <main id="main" tabIndex={-1}>
      <h1>Grant work</h1>
    </main>
  </ApplicationShell>
);

it("keeps focus on the page when widening removes the open navigation drawer", async () => {
  const user = userEvent.setup();
  render(shell);
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  const drawer = screen.getByRole("dialog", { name: "Main navigation" });
  within(drawer).getByRole("link", { name: "Funding rounds" }).focus();

  changeViewport({ compact: false });

  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it("keeps focus on the page when narrowing removes the focused sidebar", async () => {
  compact = false;
  render(shell);
  screen.getByRole("link", { name: "Funding rounds" }).focus();

  changeViewport({ compact: true });

  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});
