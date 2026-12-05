import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { demoGuide, readyDemo } from "../../../tests/demo-guide";
import { enterDemo } from "./demo-entry";
import { demoGuideLocation } from "./demo-guide-location";

const root = createRootRoute();
const router = createRouter({
  routeTree: root.addChildren(
    [
      "/app/$workspaceSlug/rounds",
      "/app/$workspaceSlug/rounds/$roundRef",
      "/app/$workspaceSlug/applications/$applicationRef",
    ].map((path) => createRoute({ getParentRoute: () => root, path })),
  ),
  history: createMemoryHistory(),
});

const entered = (state: ReturnType<typeof readyDemo>, guided?: boolean) => {
  const replace = vi.fn();
  vi.stubGlobal("location", { replace });
  enterDemo(router, state, guided);
  return replace.mock.calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("opens each kind of chapter destination on its own tab or section", () => {
  const { chapters } = demoGuide();

  expect(
    [chapters.whatChanged.destination!, chapters.commitWithinBudget.destination!].map(
      (destination) => router.buildLocation(demoGuideLocation("demo-a", destination)).href,
    ),
  ).toEqual([
    "/app/demo-a/applications/workshop-example?tab=reviews",
    "/app/demo-a/rounds/local-connections-example?section=applications",
  ]);
});

it("guided entry opens the first chapter's reviews with the guide showing", () => {
  expect(entered(readyDemo("demo-a"), true)).toEqual([
    ["/app/demo-a/applications/workshop-example?tab=reviews&guide=workshop"],
  ]);
});

it("guided entry falls back to the funding rounds when the first chapter is unresolved", () => {
  const state = readyDemo("demo-a", demoGuide({ missing: ["whatChanged"] }));

  expect(entered(state, true)).toEqual([["/app/demo-a/rounds"]]);
});

it("unguided entry and reset open the funding rounds", () => {
  expect(entered(readyDemo("demo-a"))).toEqual([["/app/demo-a/rounds"]]);
});
