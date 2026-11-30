import { expect, test } from "vite-plus/test";

import { buildIcons } from "./assets";

const INK = "#292d29";

const exported = async (name: string) => {
  const icon = (await buildIcons(INK)).find((entry) => entry.file === `${name}.svg`);
  if (icon === undefined) {
    throw new Error(`buildIcons exported no ${name}.svg.`);
  }
  return icon.svg;
};

// IconBase draws `stop` as a solid square, like `pinned`, so a stop control reads by shape.
test("exports the stop icon filled, as IconBase renders it", async () => {
  expect(await exported("stop")).toContain(`fill="${INK}"`);
});
