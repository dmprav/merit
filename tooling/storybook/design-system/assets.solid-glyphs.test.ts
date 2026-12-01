import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";

import { IconBase, iconNames } from "../../../foundation/ui/src/components/icon/icon-base.tsx";
import { buildIcons } from "./assets";

const INK = "#292d29";

const attribute = (svg: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(svg)?.[1];

// Each exported glyph must match how IconBase draws it in the app: the same stroke width, and a
// fill of the baked ink exactly where IconBase fills with the text colour (`pinned`, `stop`).
test("exports every icon with the stroke and fill IconBase renders", async () => {
  const exported = new Map((await buildIcons(INK)).map(({ file, svg }) => [file, svg]));

  const appearance = (svg: string) => ({
    strokeWidth: attribute(svg, "stroke-width"),
    fill: attribute(svg, "fill"),
  });

  const actual = iconNames.map((name) => ({
    name,
    ...appearance(exported.get(`${name}.svg`) ?? ""),
  }));
  const expected = iconNames.map((name) => {
    const rendered = appearance(renderToStaticMarkup(createElement(IconBase, { name })));
    return { ...rendered, name, fill: rendered.fill === "currentColor" ? INK : rendered.fill };
  });

  expect(actual).toEqual(expected);
  expect(expected.filter(({ fill }) => fill === INK).map(({ name }) => name)).toEqual(
    expect.arrayContaining(["pinned", "stop"]),
  );
});
