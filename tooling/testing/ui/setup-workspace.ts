import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { resetDraftStorage } from "@merit/drafts/testing";

import { mockViewport } from "./viewport";

// jsdom has no layout or scrolling; browser checks cover the rendered layout and revealed content.
vi.spyOn(window, "scrollTo").mockImplementation(() => {});
Object.defineProperty(Element.prototype, "scrollIntoView", {
  configurable: true,
  writable: true,
  value: () => {},
});

// Component tests default to desktop.
beforeEach(() => {
  mockViewport();
});

afterEach(async () => {
  cleanup();
  await resetDraftStorage();
  sessionStorage.clear();
});
