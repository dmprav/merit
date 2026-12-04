import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";
import {
  type Lookup,
  type Module,
  resolveSpecifier,
  loadModule,
  type Declaration,
  lookupExport,
  type Project,
} from "./card-declarations.ts";
import { type Member, docComment, componentMembers, keyofNames } from "./card-props.ts";

const metaSchema = z.record(
  z.string().min(1),
  z
    .array(z.string().min(1))
    .min(1)
    .refine((names) => new Set(names).size === names.length, "lists an export twice"),
);

/** Maps each card folder to the exports it documents, the first being the card's summary. */
export type CardMeta = z.infer<typeof metaSchema>;

export const parseCardMeta = (json: unknown): CardMeta => metaSchema.parse(json);

/** The token names tokens.json holds, by family, which a card's Tokens section draws on. */
export type TokenFamilies = Record<
  "color" | "spacing" | "radius" | "shadow" | "size",
  { tokens: { name: string }[] }
>;

const cssModuleImport = /\.module\.css$/;

/** Files declaring a card export; each card's styling stops at them, since they have their own card. */
type CardFiles = ReadonlySet<string>;

/** The CSS modules a declaring file imports, directly or through the internal modules it imports, up to other cards' files. */
const cssModules = (
  lookup: Lookup,
  entry: Module,
  cardFiles: CardFiles,
  seen = new Set<string>(),
): string[] => {
  if (seen.has(entry.file)) {
    return [];
  }
  seen.add(entry.file);
  return entry.body.flatMap((statement) => {
    const specifier =
      statement.type === "ImportDeclaration" || statement.type === "ExportNamedDeclaration"
        ? statement.source?.value
        : undefined;
    if (!specifier?.startsWith(".")) {
      return [];
    }
    if (cssModuleImport.test(specifier)) {
      return [path.resolve(path.dirname(entry.file), specifier)];
    }
    const file = resolveSpecifier(entry.file, specifier);
    return file && !cardFiles.has(file)
      ? cssModules(lookup, loadModule(lookup.project, file), cardFiles, seen)
      : [];
  });
};

const tokenFamilies = [
  ["color", "Colour"],
  ["spacing", "Spacing"],
  ["radius", "Radius"],
  ["shadow", "Shadow"],
  ["size", "Size"],
] as const;

const tokenSection = (used: Set<string>, tokens: TokenFamilies) => {
  const lines = tokenFamilies.flatMap(([family, label]) => {
    const names = tokens[family].tokens.map(({ name }) => name).filter((name) => used.has(name));
    return names.length === 0
      ? []
      : [`- ${label}: ${names.map((name) => `\`--${name}\``).join(", ")}`];
  });
  return lines.length === 0 ? "" : `## Tokens\n\n${lines.join("\n")}\n`;
};

type Stylesheets = { used: string[]; aliases: Map<string, string[]> };

const stripComments = (css: string) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

const referencedProperties = (value: string) =>
  [...value.matchAll(/var\(\s*--([\w-]+)/g)].map(([, name = ""]) => name);

/** Reads a stylesheet's custom property declarations: each name and the properties its value references. */
const declaredAliases = (css: string, into: Map<string, string[]>) => {
  for (const [, name = "", value = ""] of stripComments(css).matchAll(
    /--([\w-]+)\s*:\s*([^;{}]+)/g,
  )) {
    into.set(name, [...(into.get(name) ?? []), ...referencedProperties(value)]);
  }
};

/** The custom properties a stylesheet reads, including those of the modules it composes from. */
const scanStylesheet = (file: string, seen: Set<string>, into: Stylesheets): void => {
  if (seen.has(file)) {
    return;
  }
  seen.add(file);
  const text = readFileSync(file, "utf8");
  const css = stripComments(text);
  into.used.push(...referencedProperties(css));
  declaredAliases(css, into.aliases);
  for (const [, specifier = ""] of css.matchAll(/composes:[^;]*\sfrom\s+["'](\.[^"']+)["']/g)) {
    scanStylesheet(path.resolve(path.dirname(file), specifier), seen, into);
  }
};

/** Every property the stylesheets read, and each one's references through aliases, such as --gap: var(--space-2). */
const usedProperties = (files: string[], tokensCss: string) => {
  const found: Stylesheets = { used: [], aliases: new Map() };
  declaredAliases(tokensCss, found.aliases);
  const seen = new Set<string>();
  for (const file of files) {
    scanStylesheet(file, seen, found);
  }
  const used = new Set<string>();

  const visit = (name: string) => {
    if (!used.has(name)) {
      used.add(name);
      (found.aliases.get(name) ?? []).forEach(visit);
    }
  };

  found.used.forEach(visit);
  return used;
};

const propLine = (member: Member) => {
  const signature = `\`${member.name}${member.optional ? "?" : ""}: ${member.type}\``;
  const fallback = member.defaultValue === undefined ? "" : ` (default \`${member.defaultValue}\`)`;
  return `- ${signature}${fallback}${member.description === "" ? "" : ` — ${member.description}`}`;
};

/** A card's export and the declaration that makes it. */
type CardExport = { name: string; declaration: Declaration };

type Documented = { name: string; comment: string; props: Member[]; names: string[] };

/** An export's entry; the summary export repeats nothing, so it has none without props. */
const exportSection = ({ name, comment, props, names }: Documented, isSummary: boolean) =>
  isSummary && props.length === 0 && names.length === 0
    ? null
    : [
        `### \`${name}\``,
        ...(isSummary ? [] : [comment]),
        ...(props.length === 0 ? [] : [`Props:\n\n${props.map(propLine).join("\n")}`]),
        ...(names.length === 0
          ? []
          : [`Values: ${names.map((value) => `\`${value}\``).join(", ")}`]),
      ].join("\n\n");

const exportsSection = (documented: Documented[]) => {
  const sections = documented
    .map((entry, index) => exportSection(entry, index === 0))
    .filter((section) => section !== null);
  return sections.length === 0 ? [] : [`## Exports\n\n${sections.join("\n\n")}`];
};

const readme = (card: string, documented: Documented[], tokens: string) =>
  [
    `# ${card}`,
    documented[0]?.comment ?? "",
    ...exportsSection(documented),
    ...(tokens === "" ? [] : [tokens.trimEnd()]),
  ].join("\n\n") + "\n";

/** Finds each export a card lists in the entry points, reporting the ones they do not provide. */
const cardExports = (
  lookup: Lookup,
  modules: Module[],
  card: string,
  names: string[],
  problems: string[],
): CardExport[] =>
  names.flatMap((name) => {
    const declaration = modules
      .map((module) => lookupExport(lookup, module, name))
      .find((entry) => entry !== null);
    if (declaration) {
      return [{ name, declaration }];
    }
    problems.push(
      `Card "${card}": export "${name}" is not exported by @merit/ui, @merit/forms or @merit/tables.`,
    );
    return [];
  });

/**
 * Builds each card's README from the doc comments, props and CSS of the exports `meta` lists, so
 * a card cannot contradict the code. Fails, naming every card and export at fault, when a card
 * and its entry disagree, an export is missing from the entry points, or one has no doc comment.
 */
export const buildCardReadmes = ({
  meta,
  folders,
  entries,
  tokens,
  tokensCss,
}: {
  meta: CardMeta;
  folders: string[];
  entries: string[];
  tokens: TokenFamilies;
  tokensCss: string;
}) => {
  const problems = [
    ...folders
      .filter((folder) => !Object.hasOwn(meta, folder))
      .map((folder) => `Card "${folder}" has a folder but no entry in cards.json.`),
    ...Object.keys(meta)
      .filter((card) => !folders.includes(card))
      .map((card) => `cards.json lists card "${card}", which has no folder.`),
  ];
  const project: Project = { modules: new Map() };
  const lookup: Lookup = { project, seen: new Set() };
  const modules = entries.map((file) => loadModule(project, file));
  const cards = folders.filter((folder) => Object.hasOwn(meta, folder));
  const declared = new Map(
    cards.map((card) => [card, cardExports(lookup, modules, card, meta[card] ?? [], problems)]),
  );
  const cardFiles: CardFiles = new Set(
    [...declared.values()].flatMap((found) =>
      found.map(({ declaration }) => declaration.module.file),
    ),
  );
  const readmes = new Map<string, string>();
  for (const card of cards) {
    const documented: Documented[] = [];
    const files: string[] = [];
    for (const { name, declaration } of declared.get(card) ?? []) {
      const comment = docComment(declaration.module, declaration.statement);
      if (comment === null) {
        problems.push(
          `Card "${card}": export "${name}" has no doc comment in ${path.relative(REPO_ROOT, declaration.module.file)}.`,
        );
        continue;
      }
      documented.push({
        name,
        comment,
        props: [...componentMembers(lookup, declaration).values()],
        names: keyofNames(lookup, declaration),
      });
      files.push(...cssModules(lookup, declaration.module, cardFiles));
    }
    readmes.set(
      card,
      readme(card, documented, tokenSection(usedProperties(files, tokensCss), tokens)),
    );
  }
  if (problems.length > 0) {
    throw new Error(`Design-system cards do not match the code:\n- ${problems.join("\n- ")}`);
  }
  return readmes;
};
