import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it } from "vite-plus/test";

import { mockViewport } from "@merit/test-support/ui/viewport";

import { compactQuery } from "../../foundations/viewport";
import {
  ApplicationContext,
  ApplicationContextOption,
  ApplicationNavigationButton,
  ApplicationShell,
} from "./application-shell";

let updateViewport: ReturnType<typeof mockViewport>;
beforeEach(() => {
  updateViewport = mockViewport();
});

const shell = (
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
    navigation={
      <>
        <a href="#main">Funding rounds</a>
        <ApplicationNavigationButton icon="search" label="Search" onPress={() => {}} />
      </>
    }
    navigationLabel="Main navigation"
    skipLabel="Skip to content"
    openNavigationLabel="Open navigation"
    closeNavigationLabel="Close navigation"
    utility={<button type="button">Demo guide</button>}
  >
    <main id="main" tabIndex={-1}>
      <h1>Grant work</h1>
    </main>
  </ApplicationShell>
);

it.each([
  ["a sidebar navigation button", "Search"],
  ["the sidebar workspace switcher", "Alder Foundation: Switch workspace"],
  ["the sidebar utility", "Demo guide"],
])("focuses main when narrowing removes %s", async (_, name) => {
  render(shell);
  screen.getByRole("button", { name }).focus();
  expect(screen.getByRole("button", { name })).toHaveFocus();

  act(() => updateViewport({ [compactQuery]: true }));

  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

it.each([
  ["the compact header utility", "Demo guide"],
  ["the closed drawer's open button", "Open navigation"],
])("focuses main when widening removes %s", async (_, name) => {
  updateViewport({ [compactQuery]: true });
  render(shell);
  screen.getByRole("button", { name }).focus();
  expect(screen.getByRole("button", { name })).toHaveFocus();

  act(() => updateViewport({ [compactQuery]: false }));

  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});
