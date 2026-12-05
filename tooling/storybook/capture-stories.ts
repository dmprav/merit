import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, resolve } from "node:path";

import type { Browser } from "@playwright/test";
import { z } from "zod";

import { errorMessage } from "../cli.ts";
import {
  captureScreenshot,
  contextOptionsFor,
  launchVerificationBrowser,
  openTargetOnPage,
} from "./ui-verify/audit.ts";
import {
  sanitizeTargetName,
  VIEWPORT_ONLY_STORY_IDS,
  type StoryTarget,
} from "./ui-verify/targets.ts";

const DEFAULT_CONCURRENCY = 2;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const storybookIndexIdsSchema = z.object({
  entries: z.record(z.string(), z.object({ type: z.string().optional() })),
});

export type CapturedStoryEntry = {
  storyId: string;
  existsInBase: boolean;
  headPath: string | null;
  basePath: string | null;
  error?: string;
};

export type StoryCaptureReport = {
  baseAvailable: boolean;
  captures: CapturedStoryEntry[];
};

type StaticLookup =
  | { kind: "ok"; filePath: string }
  | { kind: "bad-request" }
  | { kind: "not-found" };

/** Resolves a request path inside `rootDir`, reporting malformed encoding vs. missing paths. */
const resolveStaticFile = (rootDir: string, requestUrl: string): StaticLookup => {
  let pathname: string;
  try {
    pathname = decodeURIComponent((requestUrl.split("?")[0] ?? "/").replace(/^\/+/u, ""));
  } catch {
    return { kind: "bad-request" };
  }
  const candidate = resolve(rootDir, pathname || "index.html");
  const rel = relative(rootDir, candidate);
  if (rel.startsWith("..") || !existsSync(candidate)) {
    return { kind: "not-found" };
  }
  const stats = statSync(candidate);
  if (stats.isDirectory()) {
    const index = join(candidate, "index.html");
    return existsSync(index) ? { kind: "ok", filePath: index } : { kind: "not-found" };
  }
  return { kind: "ok", filePath: candidate };
};

const handleStaticRequest = (rootDir: string, req: IncomingMessage, res: ServerResponse) => {
  const resolved = resolveStaticFile(rootDir, req.url ?? "/");
  if (resolved.kind === "bad-request") {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  if (resolved.kind === "not-found") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const contentType =
    MIME_TYPES[extname(resolved.filePath).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "Content-Type": contentType });
  res.end(readFileSync(resolved.filePath));
};

type StaticServer = {
  baseUrl: string;
  close: () => Promise<void>;
};

const startStaticServer = async (rootDir: string): Promise<StaticServer> => {
  const resolvedRoot = resolve(rootDir);
  const server = createServer((req, res) => handleStaticRequest(resolvedRoot, req, res));
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error(`Could not determine listening port for ${resolvedRoot}.`);
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
};

const readStoryIdsInIndex = (distDir: string): Set<string> => {
  const indexPath = join(distDir, "index.json");
  if (!existsSync(indexPath)) {
    return new Set();
  }
  const parsed = storybookIndexIdsSchema.parse(JSON.parse(readFileSync(indexPath, "utf8")));
  return new Set(
    Object.entries(parsed.entries)
      .filter(([, entry]) => entry.type === "story")
      .map(([id]) => id),
  );
};

const storyTargetFor = (storyId: string): StoryTarget => ({
  kind: "story",
  id: storyId,
  name: storyId,
  fullPage: !VIEWPORT_ONLY_STORY_IDS.has(storyId),
});

/** Opens one story in a fresh desktop context and captures its screenshot without running audits. */
const captureOneStory = async (
  browser: Browser,
  baseUrl: string,
  storyId: string,
  screenshotPath: string,
): Promise<string> => {
  const context = await browser.newContext(contextOptionsFor("desktop"));
  try {
    const page = await context.newPage();
    const target = storyTargetFor(storyId);
    await openTargetOnPage(page, target, baseUrl);
    await captureScreenshot(page, screenshotPath, target.fullPage);
    return screenshotPath;
  } finally {
    await context.close().catch(() => undefined);
  }
};

const captureStoryPair = async ({
  browser,
  storyId,
  headUrl,
  baseUrl,
  existsInBase,
  outDir,
}: {
  browser: Browser;
  storyId: string;
  headUrl: string;
  baseUrl: string | undefined;
  existsInBase: boolean;
  outDir: string;
}): Promise<CapturedStoryEntry> => {
  const stem = sanitizeTargetName(storyId);
  const headFile = join(outDir, "head", `${stem}.png`);
  const baseFile = join(outDir, "base", `${stem}.png`);
  rmSync(headFile, { force: true });
  rmSync(baseFile, { force: true });
  let headPath: string | null = null;
  let basePath: string | null = null;
  try {
    headPath = await captureOneStory(browser, headUrl, storyId, headFile);
    if (baseUrl && existsInBase) {
      basePath = await captureOneStory(browser, baseUrl, storyId, baseFile);
    }
    return { storyId, existsInBase, headPath, basePath };
  } catch (error) {
    return {
      storyId,
      existsInBase,
      headPath,
      basePath,
      error: errorMessage(error),
    };
  }
};

/** Runs `worker` across `items` with bounded concurrency while preserving input order. */
const mapConcurrent = async <T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = [];
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, runWorker),
  );
  return results;
};

/** Captures desktop screenshots for `storyIds` from `headDist` and optional `baseDist`. */
export const captureStories = async ({
  headDist,
  baseDist,
  storyIds,
  outDir,
  concurrency = DEFAULT_CONCURRENCY,
}: {
  headDist: string;
  baseDist?: string;
  storyIds: readonly string[];
  outDir: string;
  concurrency?: number;
}): Promise<StoryCaptureReport> => {
  mkdirSync(outDir, { recursive: true });
  const baseStoryIds = baseDist ? readStoryIdsInIndex(baseDist) : new Set<string>();
  const baseAvailable = Boolean(baseDist && baseStoryIds.size > 0);

  let headServer: StaticServer | undefined;
  let baseServer: StaticServer | undefined;
  let browser: Browser | undefined;
  try {
    headServer = await startStaticServer(headDist);
    baseServer = baseAvailable && baseDist ? await startStaticServer(baseDist) : undefined;
    browser = await launchVerificationBrowser();
    const activeBrowser = browser;
    const headUrl = headServer.baseUrl;
    const baseUrl = baseServer?.baseUrl;
    const captures = await mapConcurrent(storyIds, concurrency, (storyId) =>
      captureStoryPair({
        browser: activeBrowser,
        storyId,
        headUrl,
        baseUrl,
        existsInBase: baseAvailable && baseStoryIds.has(storyId),
        outDir,
      }),
    );
    const report: StoryCaptureReport = { baseAvailable, captures };
    writeFileSync(join(outDir, "capture.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return report;
  } finally {
    await browser?.close().catch(() => undefined);
    await baseServer?.close();
    await headServer?.close();
  }
};
