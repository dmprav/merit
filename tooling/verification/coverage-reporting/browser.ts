import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Profiler } from "node:inspector";
import { createRequire } from "node:module";
import { basename, dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import convert from "ast-v8-to-istanbul";
import { parseAstAsync } from "vite-plus";
import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";
import { isProductCoveragePath } from "../coverage.ts";

const scriptSample = z.object({
  file: z.string(),
  source: z.string(),
  coverage: z.object({
    scriptId: z.string(),
    url: z.string(),
    functions: z.array(
      z.object({
        functionName: z.string(),
        isBlockCoverage: z.boolean(),
        ranges: z.array(
          z.object({ startOffset: z.number(), endOffset: z.number(), count: z.number() }),
        ),
      }),
    ),
  }),
});

type ScriptSample = z.infer<typeof scriptSample>;

// Use the same range merger as Vitest. Its package has no TypeScript declarations.
type RangeMerger = {
  mergeScriptCovs: (samples: Profiler.ScriptCoverage[]) => Profiler.ScriptCoverage | undefined;
};

const { mergeScriptCovs } = z
  .custom<RangeMerger>(
    (module) =>
      typeof module === "object" &&
      module !== null &&
      "mergeScriptCovs" in module &&
      typeof module.mergeScriptCovs === "function",
  )
  .parse(createRequire(import.meta.url)("@bcoe/v8-coverage"));

export const browserCoverageSample = (
  origin: string,
  { source, ...coverage }: Profiler.ScriptCoverage & { source?: string },
): ScriptSample | undefined => {
  const url = URL.parse(coverage.url);
  if (url?.origin !== origin || !source?.includes("//# sourceMappingURL=data:")) {
    return undefined;
  }
  const path = decodeURIComponent(url.pathname);
  const file = path.startsWith("/@fs/")
    ? resolve("/", path.slice("/@fs/".length))
    : resolve(REPO_ROOT, "app", `.${path}`);
  return isProductCoveragePath(relative(REPO_ROOT, file)) ? { file, source, coverage } : undefined;
};

export const browserCoverageSampleName = "browser-coverage.json";

export const writeBrowserCoverage = async (directory: string, report: string) => {
  const bySource = new Map<string, { sample: ScriptSample; ranges: Profiler.ScriptCoverage[] }>();
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" });
  for (const file of files) {
    if (basename(file) !== browserCoverageSampleName) {
      continue;
    }
    const samples = z
      .array(scriptSample)
      .parse(JSON.parse(readFileSync(resolve(directory, file), "utf8")));
    for (const sample of samples) {
      // Route splits and the module imported by the router can have different offsets.
      const key = JSON.stringify([sample.file, sample.source]);
      const group = bySource.get(key) ?? { sample, ranges: [] };
      group.ranges.push(sample.coverage);
      bySource.set(key, group);
    }
  }
  if (bySource.size === 0) {
    throw new Error("Workspace browser tests produced no product coverage samples.");
  }

  const observations = [];
  for (const { sample, ranges } of bySource.values()) {
    const merged = mergeScriptCovs(ranges);
    if (merged) {
      observations.push(
        await convert({
          code: sample.source,
          ast: await parseAstAsync(sample.source),
          coverage: { ...merged, url: pathToFileURL(sample.file).href },
        }),
      );
    }
  }
  mkdirSync(dirname(report), { recursive: true });
  // Keep different transforms as separate observations for exact source-location matching.
  writeFileSync(report, JSON.stringify(observations));
};
