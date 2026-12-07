import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { mockViewport } from "@merit/test-support/ui/viewport";

import { compactQuery, pushQuery } from "../../foundations/viewport";
import { SearchPalette } from "../search-palette/search-palette";
import { ApplicationShell } from "./application-shell";

// Safari ends composition before the key that settles it: keyCode 229 with isComposing false.
const safariCompositionEscape = { key: "Escape", keyCode: 229 };

it("keeps the pushed companion panel open when Safari's Escape cancels an IME composition", () => {
  const updateViewport = mockViewport(compactQuery);
  act(() => updateViewport({ [compactQuery]: false, [pushQuery]: true }));
  const onClose = vi.fn();
  render(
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
        isOpen: true,
        onClose,
        closeLabel: "Close assistant",
        resizeLabel: "Resize assistant",
        children: <input aria-label="Ask" />,
      }}
    >
      <main id="main" tabIndex={-1}>
        <h1>Grant work</h1>
      </main>
    </ApplicationShell>,
  );

  fireEvent.keyDown(screen.getByRole("textbox", { name: "Ask" }), safariCompositionEscape);

  expect(onClose).not.toHaveBeenCalled();
});

it("keeps the search palette open when Safari's Escape cancels an IME composition", () => {
  const onEscape = vi.fn();

  const Palette = () => {
    const [value, setValue] = useState("");
    return (
      <SearchPalette
        label="Search workspace"
        resultsLabel="Results"
        value={value}
        onValueChange={setValue}
        groups={[]}
        announcement=""
        announcementId={0}
        onEscape={onEscape}
      />
    );
  };

  render(<Palette />);

  fireEvent.keyDown(screen.getByRole("searchbox"), safariCompositionEscape);

  expect(onEscape).not.toHaveBeenCalled();
});
