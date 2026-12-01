import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseCliArgs } from "../../cli.ts";
import { runGit } from "../../git.ts";
import { REPO_ROOT } from "../../paths.ts";
import { buildIcons, buildMark } from "./assets";
import { buildDeclarations, buildLibrary, exportedFiles } from "./bundle";
import { buildCardReadmes, parseCardMeta } from "./cards";
import { collectFonts } from "./fonts";
import { buildTokens, cssOnlyProperties, parseTokenMeta } from "./tokens";

const here = import.meta.dirname;
const foundations = path.join(REPO_ROOT, "foundation/ui/src/foundations");
const cards = path.join(here, "content/cards");

const USAGE = "Usage: build.ts [output-dir]";

/**
 * Reads the output directory, `dist` beside this script unless one is given. Options and extra
 * directories are errors, so a forwarded flag or typo never becomes the directory the build empties.
 */
export const parseBuildArgs = (args: readonly string[]): string => {
  const { positionals } = parseCliArgs(args, { options: {}, usage: USAGE, allowPositionals: true });
  const [outDir, ...extra] = positionals;
  if (extra.length > 0) {
    throw new Error(`Expected at most one output directory, got ${positionals.length}.\n${USAGE}`);
  }
  return path.resolve(outDir ?? path.join(here, "dist"));
};

const git = (...args: string[]) => runGit(REPO_ROOT, args).trim();

/** Card folders in catalog order: components, then patterns, each alphabetical. */
const cardNames = async () => {
  const names = (await readdir(cards, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const groups = await Promise.all(
    names.map(async (name) => {
      const marker =
        (await readFile(path.join(cards, name, "preview.html"), "utf8")).split("\n", 1)[0] ?? "";
      const group = /group="([^"]+)"/.exec(marker)?.[1];
      if (group === undefined) {
        throw new Error(`${name}/preview.html must start with an @dsCard marker naming its group.`);
      }
      return { name, group };
    }),
  );
  return groups
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
    .map(({ name }) => name);
};

const themeSelectors = (css: string, themes: { id: string; selector: string }[]) =>
  themes
    .slice(1)
    .reduce((text, theme) => text.replaceAll(theme.selector, `[data-theme="${theme.id}"]`), css);

const main = async (output: string) => {
  const relative = path.relative(output, here);
  if (relative === "" || !relative.startsWith("..")) {
    throw new Error(`Refusing to write to ${output}: it contains the design-system source.`);
  }
  const project = path.join(output, "project");
  const components = path.join(project, "components");

  // Validate tokens and cards before deleting the previous export, so a missing doc comment keeps it.
  const tokensCss = await readFile(path.join(foundations, "tokens.css"), "utf8");
  const meta = parseTokenMeta(
    JSON.parse(await readFile(path.join(here, "tokens.meta.json"), "utf8")),
  );
  const fonts = await collectFonts();
  const tokens = buildTokens(tokensCss, meta, {
    provenance: {
      source: "github",
      repo: "dmprav/merit",
      ref: `${git("rev-parse", "--abbrev-ref", "HEAD")}@${git("rev-parse", "--short", "HEAD")}`,
      packages: ["foundation/ui", "foundation/forms", "foundation/tables"],
      producer: "tooling/storybook/design-system",
      synced: new Date().toISOString().slice(0, 10),
    },
    fonts: fonts.map((font) => font.face),
  });
  const names = await cardNames();
  const readmes = buildCardReadmes({
    meta: parseCardMeta(JSON.parse(await readFile(path.join(here, "content/cards.json"), "utf8"))),
    folders: names,
    entries: await exportedFiles(),
    tokens,
    tokensCss,
  });

  await rm(output, { recursive: true, force: true });
  await mkdir(components, { recursive: true });
  await mkdir(path.join(project, "fonts"), { recursive: true });
  for (const font of fonts) {
    await cp(font.path, path.join(project, font.face.file));
  }
  await writeFile(path.join(project, "tokens.json"), `${JSON.stringify(tokens, null, 2)}\n`);

  await cp(path.join(here, "content/README.md"), path.join(project, "README.md"));
  await cp(path.join(here, "content/assets"), path.join(project, "assets"), { recursive: true });
  await cp(cards, components, { recursive: true });
  await cp(path.join(here, "content/cover"), path.join(components, "Cover"), { recursive: true });

  for (const [card, text] of readmes) {
    await writeFile(path.join(components, card, "README.md"), text);
  }
  await buildLibrary(components, names);
  const library = await readFile(path.join(components, "bundle.css"), "utf8");
  const documentDefaults = await Promise.all(
    ["reset.css", "base.css"].map((file) => readFile(path.join(foundations, file), "utf8")),
  );
  await writeFile(
    path.join(components, "bundle.css"),
    [
      "/* Merit — values tokens.json cannot hold, document defaults and every component's CSS Module. Colors, spacing, radii, shadows and sizes come from the tokens.css the design system generates from tokens.json. */",
      cssOnlyProperties(tokensCss, meta),
      ...documentDefaults.map((css) => themeSelectors(css, meta.themes)),
      library,
    ].join("\n"),
  );
  await buildDeclarations(path.join(components, "index.d.ts"));

  const colors = new Map(tokens.color.tokens.map((token) => [token.name, token.value]));

  const ink = (name: string) => {
    const value = colors.get(name);
    if (typeof value !== "string") {
      throw new Error(`Assets need one ${name} color across themes.`);
    }
    return value;
  };

  await mkdir(path.join(project, "assets/Icons"), { recursive: true });
  for (const { file, svg } of await buildIcons(ink("foreground"))) {
    await writeFile(path.join(project, "assets/Icons", file), svg);
  }
  await writeFile(
    path.join(project, "assets/Logos/merit-mark.svg"),
    await buildMark(ink("action")),
  );

  console.log(`Design system written to ${project} (${names.length} cards).`);
};

if (import.meta.main) {
  await main(parseBuildArgs(process.argv.slice(2)));
}
