const mediaQueryList = (media: string, matches: boolean) => {
  const target = new EventTarget();
  const list: MediaQueryList & { matches: boolean } = Object.assign(target, {
    media,
    matches,
    onchange: null,
    addListener(listener: MediaQueryList["onchange"]) {
      if (listener) {
        list.addEventListener("change", listener);
      }
    },
    removeListener(listener: MediaQueryList["onchange"]) {
      if (listener) {
        list.removeEventListener("change", listener);
      }
    },
  });
  return list;
};

/** Installs a viewport with the given queries matched and returns a function to change matches. */
export const mockViewport = (...initialMatches: string[]) => {
  const matches = new Map(initialMatches.map((query) => [query, true]));
  const lists = new Map<string, ReturnType<typeof mediaQueryList>[]>();

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const list = mediaQueryList(query, matches.get(query) ?? false);
      const existing = lists.get(query);
      if (existing) {
        existing.push(list);
      } else {
        lists.set(query, [list]);
      }
      return list;
    },
  });

  return (updates: Record<string, boolean | undefined>) => {
    const changed: ReturnType<typeof mediaQueryList>[] = [];
    for (const [query, match] of Object.entries(updates)) {
      if (match === undefined || match === (matches.get(query) ?? false)) {
        continue;
      }
      matches.set(query, match);
      for (const list of lists.get(query) ?? []) {
        list.matches = match;
        changed.push(list);
      }
    }

    for (const list of changed) {
      // jsdom provides Event but does not implement MediaQueryListEvent.
      const event = Object.assign(new Event("change"), {
        media: list.media,
        matches: list.matches,
      });
      list.dispatchEvent(event);
      list.onchange?.(event);
    }
  };
};
