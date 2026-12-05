import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { REPO_ROOT } from "../paths.ts";

const documents = {
  "README.md": `# Start

Ordinary Markdown can contain {literal braces}.

[Same page](#start), [component](component.mdx#details-1), and [source](example.ts).

| Guide |
| ----- |
| [Read][guide] |

[guide]: guide%20name.md#guide

![Diagram](diagram.svg)
[External](https://example.invalid/missing)
[Public guide](/docs/applications)

\`[Inline example](missing-inline.md)\`

\`\`\`md
[Fenced example](missing-fenced.md)
\`\`\`
`,
  "guide name.md": "# Guide\n",
  "component.mdx": `import { Canvas } from "@storybook/addon-docs/blocks";
import * as Stories from "./example.stories";

export const example = "[Example](not-a-markdown-link.md)";

# Component

<Canvas of={Stories.Default} />

## Details

[Back](README.md#start)
[Storybook](?path=/story/components-example--default)

<section>

## Details

[Guide](guide%20name.md#guide)

</section>
`,
  "example.ts": "export const example = true;\n",
  "diagram.svg": '<svg xmlns="http://www.w3.org/2000/svg" />\n',
  "dist/README.md": "[Ignored build output](missing-dist.md)\n",
  "node_modules/example/README.md": "[Ignored dependency](missing-dependency.md)\n",
};

const checkDocs = (overrides: Record<string, string> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), "merit-docs-"));

  try {
    for (const [name, source] of Object.entries({ ...documents, ...overrides })) {
      const path = join(directory, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source);
    }

    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, "node_modules/remark-cli/cli.js"),
        ".",
        "--rc-path",
        join(REPO_ROOT, ".remarkrc.mjs"),
        "--ext",
        "md,mdx",
        "--ignore-path",
        join(REPO_ROOT, ".gitignore"),
        "--ignore-path-resolve-from",
        "cwd",
        "--frail",
        "--no-stdout",
        "--quiet",
        "--no-color",
      ],
      { cwd: directory, encoding: "utf8", timeout: 10_000 },
    );

    if (result.error) {
      throw result.error;
    }

    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

it("checks Markdown and MDX links while ignoring examples, runtime URLs, and generated files", () => {
  const result = checkDocs();

  expect(result.status, result.output).toBe(0);
  expect(result.output).toBe("");
});

it.each([
  ["broken.md", "[Missing file](missing.md)", "missing-file"],
  [".agents/tasks/broken.md", "[Missing file](missing.md)", "missing-file"],
  ["broken.md", "[Missing MDX anchor](component.mdx#missing)", "missing-heading-in-file"],
  ["broken.mdx", "[Missing Markdown anchor](README.md#missing)", "missing-heading-in-file"],
])("rejects %s containing %s", (file, link, rule) => {
  const result = checkDocs({ [file]: link });

  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain(file);
  expect(result.output).toContain("1:1");
  expect(result.output).toContain(rule);
});

const contributorDocuments = {
  "package.json": '{"name":"fixture","type":"module"}',
  "vite.config.ts": 'export default { run: { tasks: { build: "echo build" } } };',
  "foundation/example/package.json": '{"name":"@merit/example"}',
  "foundation/example/tasks.ts": 'export const tasks = { test: "echo test" };',
  "foundation/example/vite.config.ts":
    'import { tasks } from "./tasks"; export default { run: { tasks } };',
  "tools/example.ts": 'throw new Error("Docs checks must never run this script");',
  "docs/guides/README.md": "[Instructions][guide]\n\n[guide]: ./use%20commands.md#usage",
  "docs/guides/use commands.md": [
    "# Usage",
    "",
    "`vp run fixture#build`, `vp run build --argument`, `vp run --no-cache @merit/example#test`, `vp run -r test`.",
    "",
    "`vp run --last-details`, `vp run <package>#test`, `vpx external-tool`.",
    "",
    "```sh",
    "vpx tools/example.ts --flag",
    "```",
    "",
    "```md",
    "vp run illustrative-command",
    "```",
  ].join("\n"),
  "docs/decisions/README.md": "[Decision](0020-example.md), [prior decision](0021-prior.md)",
  "docs/decisions/0021-prior.md": "# Prior decision\n\nSuperseded 28 November 2026.",
  "docs/decisions/0020-example.md": "# An example\n\n\nAccepted 29 February 2024. More detail.",
};

it("checks contributor docs against their area, decision, and workspace contracts", () => {
  const valid = checkDocs(contributorDocuments);
  expect(valid.status, valid.output).toBe(0);

  const invalid = checkDocs({
    ...contributorDocuments,
    "docs/guides/README.md": "[unused]: ./use%20commands.md",
    "docs/decisions/0020-example.md": "## An example\n\nAccepted 30 February 2024.",
    "docs/decisions/0021-prior.md": "# Prior decision\n\nBananas 7 November 2026.",
    "README.md": "`vp run missing-root`",
    "docs/guides/use commands.md": [
      "`vp run @merit/example#missing-task`, `vp run @merit/missing#test`.",
      "```sh",
      "vpx tools/missing.ts",
      "```",
    ].join("\n"),
  });
  expect(invalid.status, invalid.output).toBe(1);
  for (const diagnostic of [
    "Link sibling document use commands.md",
    "Start the decision record with its title",
    "Start the first paragraph with a status and date",
    "Unknown vp run task: missing-root",
    "Unknown vp run task: @merit/example#missing-task",
    "Unknown vp run task: @merit/missing#test",
    "Local vpx script does not exist: tools/missing.ts",
  ]) {
    expect(invalid.output).toContain(diagnostic);
  }
  expect(invalid.output.match(/Start the first paragraph with a status and date/g)).toHaveLength(2);
}, 30_000);

it("rejects stale commands in contributor guidance for agents", () => {
  const result = checkDocs({
    ...contributorDocuments,
    "AGENTS.md": "`vp run missing-agent-task`",
    ".agents/skills/example/references/commands.md":
      "```sh\nvpx tools/missing-agent-script.ts\n```",
    ".agents/tasks/example/check.md": "`vp run missing-check-task`",
  });

  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("Unknown vp run task: missing-agent-task");
  expect(result.output).toContain("Local vpx script does not exist: tools/missing-agent-script.ts");
  expect(result.output).toContain("Unknown vp run task: missing-check-task");
});

it("requires a guide link for each foundation package", () => {
  const result = checkDocs({
    "docs/guides/README.md": "[Shared primitives](shared-primitives.md)",
    "docs/guides/shared-primitives.md":
      "# Shared primitives\n\n[Indexed](../../foundation/indexed/package.json)\n\n[Helper](../../foundation/missing/helper.ts)",
    "foundation/indexed/package.json": '{"name":"@merit/indexed"}',
    "foundation/missing/package.json": '{"name":"@merit/missing"}',
    "foundation/missing/helper.ts": "export const example = true;",
  });

  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("docs/guides/shared-primitives.md");
  expect(result.output).toContain("Link foundation package foundation/missing from this guide");
  expect(result.output).toContain("foundation-index");
  expect(result.output).not.toContain("Link foundation package foundation/indexed");
});

it("keeps AGENTS.md within its concise routing-map budget", () => {
  const contents = readFileSync(join(REPO_ROOT, "AGENTS.md"), "utf8");
  const lines = contents.trimEnd().split(/\r?\n/);

  expect(lines.length).toBeLessThanOrEqual(50);
  expect(Buffer.byteLength(contents, "utf8")).toBeLessThanOrEqual(4096);
});

it("keeps review rubrics within their concise universal rubric budgets", () => {
  for (const rubricPath of [
    ".agents/skills/build-feature/review.md",
    ".agents/skills/build-feature/architecture-review.md",
  ]) {
    const contents = readFileSync(join(REPO_ROOT, rubricPath), "utf8");
    const lines = contents.trimEnd().split(/\r?\n/);

    expect(lines.length, rubricPath).toBeLessThanOrEqual(95);
    expect(Buffer.byteLength(contents, "utf8"), rubricPath).toBeLessThanOrEqual(4800);
    expect(contents, rubricPath).not.toMatch(/^## Known escapes$/m);
  }
});

const greptileFilesSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        description: z.string().min(1),
        scope: z.array(z.string().min(1)).min(1).optional(),
      }),
    )
    .min(1),
});

const unquoteYamlScalar = (raw: string) => {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

const parseCodeRabbitFilePatterns = (yamlText: string) => {
  const lines = yamlText.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => /^\s*filePatterns:\s*$/.test(line));
  if (startIdx === -1) {
    throw new Error("Missing knowledge_base.code_guidelines.filePatterns in .coderabbit.yaml");
  }
  const baseIndent = lines[startIdx]?.search(/\S/) ?? 0;
  const entries: Array<{ files: string; applyTo?: string[] }> = [];
  let current: { files?: string; applyTo?: string[] } | null = null;

  const commitCurrent = () => {
    if (!current) {
      return;
    }
    if (!current.files) {
      throw new Error("Malformed filePatterns entry missing `files` in .coderabbit.yaml");
    }
    entries.push({ files: current.files, applyTo: current.applyTo });
    current = null;
  };

  for (const rawLine of lines.slice(startIdx + 1)) {
    if (/^\s*(?:#.*)?$/.test(rawLine)) {
      continue;
    }
    const indent = rawLine.search(/\S/);
    if (indent <= baseIndent) {
      break;
    }
    const itemMatch = /^\s*-\s+(.*)$/.exec(rawLine);
    if (itemMatch?.[1]) {
      commitCurrent();
      const rest = itemMatch[1].trim();
      const kvMatch = /^(files|applyTo):\s*(.+)$/.exec(rest);
      if (kvMatch?.[1] && kvMatch[2]) {
        const value = unquoteYamlScalar(kvMatch[2]);
        current =
          kvMatch[1] === "files"
            ? { files: value }
            : { applyTo: value.split(",").map((part) => part.trim()) };
      } else {
        current = { files: unquoteYamlScalar(rest) };
      }
      continue;
    }
    const propMatch = /^\s+(files|applyTo):\s*(.+)$/.exec(rawLine);
    if (propMatch?.[1] && propMatch[2] && current) {
      const value = unquoteYamlScalar(propMatch[2]);
      if (propMatch[1] === "files") {
        current.files = value;
      } else {
        current.applyTo = value.split(",").map((part) => part.trim());
      }
      continue;
    }
    throw new Error(`Unexpected line inside filePatterns in .coderabbit.yaml: ${rawLine}`);
  }
  commitCurrent();
  return entries;
};

const parseToneInstructions = (yamlText: string) => {
  const lines = yamlText.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => /^tone_instructions:\s*[>|][-+]?\s*$/.test(line));
  if (startIdx === -1) {
    const inline = lines.find((line) => /^tone_instructions:\s*\S/.test(line));
    return inline ? unquoteYamlScalar(inline.slice("tone_instructions:".length)) : "";
  }
  const blockLines: string[] = [];
  for (const rawLine of lines.slice(startIdx + 1)) {
    if (rawLine.trim() === "") {
      blockLines.push("");
      continue;
    }
    if (!/^\s/.test(rawLine)) {
      break;
    }
    blockLines.push(rawLine.trim());
  }
  while (blockLines.length > 0 && blockLines.at(-1) === "") {
    blockLines.pop();
  }
  return blockLines.reduce((acc, line, index) => {
    if (index === 0) {
      return line;
    }
    if (line === "") {
      return `${acc}\n`;
    }
    return acc.endsWith("\n") ? `${acc}${line}` : `${acc} ${line}`;
  }, "");
};

it("keeps Greptile and CodeRabbit review guide lists valid and aligned", () => {
  const greptileConfig = greptileFilesSchema.parse(
    JSON.parse(readFileSync(join(REPO_ROOT, ".greptile/files.json"), "utf8")),
  );
  const greptilePaths = greptileConfig.files.map((entry) => entry.path);
  expect(new Set(greptilePaths).size).toBe(greptilePaths.length);

  const coderabbitYaml = readFileSync(join(REPO_ROOT, ".coderabbit.yaml"), "utf8");
  const toneInstructions = parseToneInstructions(coderabbitYaml);
  expect(toneInstructions.length).toBeGreaterThan(0);
  expect(toneInstructions.length).toBeLessThanOrEqual(250);

  const coderabbitEntries = parseCodeRabbitFilePatterns(coderabbitYaml);
  const coderabbitPaths = coderabbitEntries.map((entry) => entry.files);
  expect(new Set(coderabbitPaths).size).toBe(coderabbitPaths.length);

  expect(greptilePaths).toContain(".agents/skills/build-feature/review.md");
  expect(greptilePaths).toContain(".agents/skills/build-feature/architecture-review.md");
  expect([...coderabbitPaths].sort()).toEqual([...greptilePaths].sort());

  const coderabbitByPath = new Map(coderabbitEntries.map((entry) => [entry.files, entry]));
  for (const entry of greptileConfig.files) {
    const fullPath = join(REPO_ROOT, entry.path);
    expect(existsSync(fullPath) && statSync(fullPath).isFile(), `missing file: ${entry.path}`).toBe(
      true,
    );
    expect(coderabbitByPath.get(entry.path)?.applyTo, `scope mismatch for ${entry.path}`).toEqual(
      entry.scope,
    );
  }
});
