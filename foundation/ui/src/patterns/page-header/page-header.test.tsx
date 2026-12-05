import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { mockViewport } from "@merit/test-support/ui/viewport";

import { PageHeader } from "./page-header";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("republishes its offset when the viewport height alone stops the header sticking", () => {
  let sticky = true;
  const changeViewport = mockViewport();
  const matchMedia = vi.spyOn(window, "matchMedia");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    () => ({ position: sticky ? "sticky" : "static" }) as CSSStyleDeclaration,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    height: 80,
  } as DOMRect);

  const { container } = render(<PageHeader title="Round" />);
  const [stickyQuery] = matchMedia.mock.lastCall!;
  act(() => changeViewport({ [stickyQuery]: true }));
  const page = container as HTMLElement;
  expect(page.style.getPropertyValue("--page-header-height")).toBe("80px");

  sticky = false;
  act(() => changeViewport({ [stickyQuery]: false }));

  expect(page.style.getPropertyValue("--page-header-height")).toBe("0px");
});
