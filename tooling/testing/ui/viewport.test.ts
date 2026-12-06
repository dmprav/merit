import { expect, it, vi } from "vite-plus/test";

import { mockViewport } from "./viewport";

it("updates every list for changed queries and only notifies their current listeners", () => {
  const compact = "(max-width: 600px)";
  const wide = "(min-width: 1400px)";
  const changeViewport = mockViewport(compact);
  const compactList = window.matchMedia(compact);
  const secondCompactList = window.matchMedia(compact);
  const wideList = window.matchMedia(wide);
  const changed = vi.fn();
  const removed = vi.fn();
  const wideChanged = vi.fn();
  compactList.addEventListener("change", changed);
  secondCompactList.addEventListener("change", removed);
  secondCompactList.removeEventListener("change", removed);
  wideList.addListener(wideChanged);
  const onChange = vi.fn();
  secondCompactList.onchange = onChange;

  expect(compactList.matches).toBe(true);
  expect(wideList.matches).toBe(false);

  changeViewport({ [compact]: false, [wide]: false });

  expect(compactList.matches).toBe(false);
  expect(secondCompactList.matches).toBe(false);
  expect(window.matchMedia(compact).matches).toBe(false);
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "change", media: compact, matches: false }),
  );
  expect(removed).not.toHaveBeenCalled();
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "change", media: compact, matches: false }),
  );
  expect(wideChanged).not.toHaveBeenCalled();

  changeViewport({ [wide]: true });

  expect(wideList.matches).toBe(true);
  expect(wideChanged).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "change", media: wide, matches: true }),
  );
  expect(changed).toHaveBeenCalledOnce();
});
