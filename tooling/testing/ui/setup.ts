import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vite-plus/test";

import { mockViewport } from "./viewport";

// jsdom has no layout, so nothing scrolls into view; browser checks cover revealed content.
Object.defineProperty(Element.prototype, "scrollIntoView", {
  configurable: true,
  writable: true,
  value: () => {},
});

// Component tests default to desktop.
beforeEach(() => {
  mockViewport();
});

afterEach(cleanup);
