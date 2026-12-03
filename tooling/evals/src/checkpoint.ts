import { randomUUID } from "node:crypto";
import { link, lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { acquireFileLock } from "../../agents/file-lock.ts";

const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const publish = async (path: string, payload: string, create: boolean) => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, payload, {
      flag: "wx",
      mode: 0o600,
    });
    if (create) {
      await link(temporary, path);
    } else {
      await rename(temporary, path);
    }
  } finally {
    await rm(temporary, { force: true });
  }
};

/** Hold the report lock until the last checkpoint has been published. */
export const openCheckpoint = async <Report>(
  file: string,
  source: { initial: Report } | { resume: (data: unknown) => Report },
) => {
  const path = join(await realpath(dirname(file)), basename(file));
  const release = await acquireFileLock(`${path}.lock`, { label: "eval report", timeoutMs: 0 });
  try {
    let report: Report;
    if ("initial" in source) {
      report = source.initial;
      await publish(path, serialize(report), true);
    } else {
      if (!(await lstat(path)).isFile()) {
        throw new Error(`Resume requires a regular report file: ${file}`);
      }
      report = source.resume(JSON.parse(await readFile(path, "utf8")));
    }

    let pending = Promise.resolve();
    let closing: Promise<void> | undefined;
    return {
      report,
      save: (snapshot: Report) => {
        if (closing) {
          throw new Error(`Eval checkpoint already closed: ${file}`);
        }
        const payload = serialize(snapshot);
        const saved = pending.then(() => publish(path, payload, false));
        // Each save reports its own failure, allowing a later snapshot to retry publication.
        pending = saved.catch(() => {});
        return saved;
      },
      close: () => (closing ??= pending.then(release)),
    };
  } catch (error) {
    release();
    throw error;
  }
};
