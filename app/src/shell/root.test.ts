import { expect, it } from "vite-plus/test";

import { defaultLocale } from "@merit/i18n";

import { Route } from "./root";

it("disables Zod's browser JIT with a classic script", () => {
  const head = Route.options.head?.({
    match: { context: { locale: defaultLocale } },
  } as never);
  expect(head).toMatchObject({
    scripts: [{ children: "globalThis.__zod_globalConfig={jitless:true}" }],
  });
});
