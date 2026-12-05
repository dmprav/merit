import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import type { remark } from "remark";
import type { Plugin, Transformer } from "unified";
import { loadConfigFromFile } from "vite-plus";
import { z } from "zod";

import { loadWorkspacePackages } from "./ci-changes.ts";

type Document = ReturnType<ReturnType<typeof remark>["parse"]>;

type Node = Document | Document["children"][number];

type DocumentFile = Parameters<Transformer<Document>>[1];

const descendants = (node: Node): Node[] =>
  "children" in node ? [node, ...node.children.flatMap(descendants)] : [node];

const nodeText = (node: Node) =>
  descendants(node)
    .map((child) => ("value" in child ? child.value : ""))
    .join("");

const linkedTargets = (tree: Document, path: string) => {
  const links = new Set<string>();
  const references = new Set<string>();
  const definitions = new Map<string, string>();
  for (const node of descendants(tree)) {
    if (node.type === "link") {
      links.add(node.url);
    }
    if (node.type === "linkReference") {
      references.add(node.identifier);
    }
    if (node.type === "definition") {
      definitions.set(node.identifier, node.url);
    }
  }
  for (const id of references) {
    const url = definitions.get(id);
    if (url) {
      links.add(url);
    }
  }
  return new Set(
    Array.from(links, (href) => URL.parse(href, pathToFileURL(path))?.href.split(/[?#]/)[0]),
  );
};

const missingIndexLinks = (tree: Document, path: string) => {
  const targets = linkedTargets(tree, path);
  return readdirSync(dirname(path), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md")
    .map((entry) => entry.name)
    .filter((name) => !targets.has(pathToFileURL(join(dirname(path), name)).href));
};

const checkFoundationIndex = (tree: Document, file: DocumentFile) => {
  const targets = linkedTargets(tree, file.path);
  const foundation = join(file.cwd, "foundation");
  for (const entry of readdirSync(foundation, { withFileTypes: true })) {
    const manifest = pathToFileURL(join(foundation, entry.name, "package.json")).href;
    if (entry.isDirectory() && !targets.has(manifest)) {
      file.message(
        `Link foundation package foundation/${entry.name} from this guide using its package.json`,
        tree,
        "merit:foundation-index",
      );
    }
  }
};

const decisionDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

const hasDecisionMetadata = (text: string) => {
  const date =
    /^(?:Proposed|Accepted|Rejected|Deprecated|Superseded) (\d{1,2} [A-Z][a-z]+ \d{4})(?:\.|$)/.exec(
      text,
    )?.[1];
  if (!date) {
    return false;
  }
  const parsed = new Date(`${date} UTC`);
  return Number.isFinite(parsed.getTime()) && decisionDate.format(parsed) === date;
};

const workspaceTasks = async (root: string) => {
  const { name } = z
    .object({ name: z.string() })
    .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
  const packages = [{ name, dir: "" }, ...loadWorkspacePackages(root)];
  const targets = new Set<string>();
  const recursive = new Set<string>();
  for (const pkg of packages) {
    const directory = join(root, pkg.dir);
    const config = await loadConfigFromFile(
      { command: "serve", mode: "test" },
      join(directory, "vite.config.ts"),
      directory,
    );
    for (const task of Object.keys(config?.config.run?.tasks ?? {})) {
      if (!pkg.dir) {
        targets.add(task);
      }
      targets.add(`${pkg.name}#${task}`);
      recursive.add(task);
    }
  }
  return { targets, recursive };
};

// Remark checks all the documents in one invocation. Share the effective task catalog across them.
const catalogs = new Map<string, ReturnType<typeof workspaceTasks>>();

const taskCatalog = (root: string) => {
  const existing = catalogs.get(root);
  if (existing) {
    return existing;
  }
  const tasks = workspaceTasks(root);
  catalogs.set(root, tasks);
  return tasks;
};

const runFlags = new Set(["--cache", "--no-cache", "-r", "--recursive"]);

const commandProblem = async (line: string, root: string) => {
  const tokens = line.trim().split(/\s+/);
  const [command, subcommand] = tokens;
  if (command === "vpx" && subcommand && /^(?:[\w./-]+\.)[cm]?[jt]sx?$/.test(subcommand)) {
    if (!statSync(join(root, subcommand), { throwIfNoEntry: false })?.isFile()) {
      return `Local vpx script does not exist: ${subcommand}`;
    }
  }
  if (command !== "vp" || subcommand !== "run") {
    return undefined;
  }
  const args = tokens.slice(2);
  const targetIndex = args.findIndex((arg) => !runFlags.has(arg));
  const target = args[targetIndex];
  if (!target || !/^(?:(?:@[\w-]+\/)?[\w-]+#)?[\w][\w:-]*$/.test(target)) {
    return undefined;
  }
  const catalog = await taskCatalog(root);
  const recursive = args
    .slice(0, targetIndex)
    .some((flag) => flag === "-r" || flag === "--recursive");
  const tasks = recursive && !target.includes("#") ? catalog.recursive : catalog.targets;
  if (!tasks.has(target)) {
    return `Unknown vp run task: ${target}`;
  }
  return undefined;
};

const checkDecision = (tree: Document, file: DocumentFile) => {
  const [title, metadata] = tree.children;
  if (title?.type !== "heading" || title.depth !== 1 || !nodeText(title).trim()) {
    file.message(
      "Start the decision record with its title as an H1",
      title ?? tree,
      "merit:decision-title",
    );
  }
  if (metadata?.type !== "paragraph" || !hasDecisionMetadata(nodeText(metadata))) {
    file.message(
      "Start the first paragraph with a status and date, e.g. Accepted 7 November 2026.",
      metadata ?? tree,
      "merit:decision-metadata",
    );
  }
};

const checkGuideCommands = async (tree: Document, file: DocumentFile) => {
  for (const node of descendants(tree)) {
    if (
      node.type !== "inlineCode" &&
      !(node.type === "code" && /^(sh|bash|zsh|shell)$/.test(node.lang ?? ""))
    ) {
      continue;
    }
    for (const line of node.value.split("\n")) {
      const problem = await commandProblem(line, file.cwd);
      if (problem) {
        file.message(problem, node, "merit:command");
      }
    }
  }
};

export const contributorDocs: Plugin<[], Document> = () => async (tree, file) => {
  const path = relative(file.cwd, file.path);
  if (/^docs\/(?:foundations|decisions|workflows|domain|guides)\/[^/]+\.md$/.test(path)) {
    if (!existsSync(join(dirname(file.path), "README.md"))) {
      file.message("Create the area README.md and link this document", tree, "merit:index");
    } else if (file.basename === "README.md") {
      for (const name of missingIndexLinks(tree, file.path)) {
        file.message(`Link sibling document ${name} from this index`, tree, "merit:index");
      }
    }
  }
  if (/^docs\/decisions\/\d+-[^/]+\.md$/.test(path)) {
    checkDecision(tree, file);
  }
  if (path === "docs/guides/shared-primitives.md") {
    checkFoundationIndex(tree, file);
  }
  if (
    path === "README.md" ||
    path === "AGENTS.md" ||
    /^docs\/guides\/[^/]+\.md$/.test(path) ||
    /^\.agents\/(?:skills|tasks)\/.+\.md$/.test(path)
  ) {
    await checkGuideCommands(tree, file);
  }
};
