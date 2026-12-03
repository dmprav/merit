import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vite-plus/test";

import { openCheckpoint } from "./checkpoint";

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, rename: vi.fn(fs.rename) };
});

test("publishes overlapping snapshots in call order and holds the lock while closing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "merit-eval-checkpoint-"));
  try {
    const file = join(directory, "report.json");
    const checkpoint = await openCheckpoint(file, { initial: { results: [0] } });
    const { rename: publish } = await vi.importActual<{ rename: typeof rename }>(
      "node:fs/promises",
    );
    const interleaving = new EventEmitter();
    const writing = once(interleaving, "writing");
    const resumeWrite = once(interleaving, "resumeWrite");
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      interleaving.emit("writing");
      await resumeWrite;
      await publish(from, to);
    });

    const older = checkpoint.save({ results: [1] });
    await writing;
    const snapshot = { results: [1, 2] };
    const newer = checkpoint.save(snapshot);
    snapshot.results.push(3);
    const closing = checkpoint.close();
    const heldWhileWriting = existsSync(`${file}.lock`);
    interleaving.emit("resumeWrite");

    await Promise.all([older, newer, closing]);
    expect(heldWhileWriting).toBe(true);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ results: [1, 2] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
