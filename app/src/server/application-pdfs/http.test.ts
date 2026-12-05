import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import { intakeLimits } from "@merit/applications/domain";
import { setErrorReporter } from "@merit/telemetry/errors";

import { createApplicationPdfHttp } from "./http.server";
import { readDemoPdf } from "./samples.server";

const origin = "https://merit.example";
const workspace = "alder";
const roundId = "01h000000000";
const id = "cd1a7e38-7457-4c84-97d7-a53120949e31";
const pdf = { id, filename: "Budget.pdf", byteLength: 25 };
const reference = { objectKey: "files/" + id, byteLength: 25, sha256: "0".repeat(64) };
const actor = { userId: "manager" };

afterEach(() => setErrorReporter(null));

const transport = (
  kind: "standard" | "demo" | null = "standard",
  inspectorPath = process.env.PATH,
) => {
  const repo = {
    uploadAccess: vi.fn(async () => kind),
    register: vi.fn(
      async (): Promise<
        { status: "saved"; pdf: typeof pdf } | { status: "capped" } | { status: "unavailable" }
      > => ({ status: "saved", pdf }),
    ),
    discard: vi.fn(async () => true),
    forManager: vi.fn(
      async (): Promise<
        | { filename: string; reference: typeof reference }
        | { filename: string; sample: "proposal" | "budget" | "revised-budget"; byteLength: number }
        | null
      > => ({ filename: pdf.filename, reference }),
    ),
    forReviewer: vi.fn(async () => null),
  };
  const storage = {
    prepareFile: vi.fn(() => reference),
    putFile: vi.fn(async () => undefined),
    deleteFile: vi.fn(async () => undefined),
    readFile: vi.fn(async () => new Uint8Array(25)),
  };

  const handle = createApplicationPdfHttp(storage, inspectorPath);

  const send = (params: string, init?: RequestInit) =>
    handle(
      new Request(origin + "/api/application-pdfs/alder?" + params, init),
      workspace,
      origin,
      async () => ({ status: "authenticated", actor }),
      repo,
    );

  return { repo, storage, send };
};

const upload: RequestInit = {
  method: "POST",
  headers: { origin, "content-type": "application/pdf" },
  body: new Uint8Array(readDemoPdf("budget")!.bytes),
};
const roundUpload = "roundId=" + roundId + "&filename=Budget.pdf";

it("requires same-origin manager access before storing a file and returns only public metadata", async () => {
  const denied = transport(null);
  expect((await denied.send(roundUpload, upload)).status).toBe(404);
  expect(denied.storage.putFile).not.toHaveBeenCalled();
  const { repo, storage, send } = transport();
  expect(
    (await send(roundUpload, { ...upload, headers: { origin: "https://other.example" } })).status,
  ).toBe(403);
  expect(repo.uploadAccess).not.toHaveBeenCalled();
  const result = await send(roundUpload, upload);
  expect(result.status).toBe(201);
  expect(await result.json()).toEqual(pdf);
  expect(storage.prepareFile).toHaveBeenCalledOnce();
  expect(repo.register).toHaveBeenCalledWith(
    actor,
    { workspaceSlug: workspace, roundId },
    {
      filename: pdf.filename,
      reference,
    },
  );
  expect(storage.putFile).toHaveBeenCalledOnce();
  expect(repo.register.mock.invocationCallOrder[0]).toBeLessThan(
    storage.putFile.mock.invocationCallOrder[0] ?? 0,
  );
});

it("rejects incorrect file contents and enforces the size limit without Content-Length", async () => {
  const { storage, send } = transport();
  expect((await send(roundUpload, { ...upload, body: "plain text" })).status).toBe(415);
  expect((await send(roundUpload, { ...upload, body: "%PDF-1.7\ntruncated" })).status).toBe(415);
  expect(
    (await send(roundUpload, { ...upload, body: new Uint8Array(intakeLimits.pdfBytes + 1) }))
      .status,
  ).toBe(413);
  expect((await send(roundUpload, { ...upload, body: "%PDF-1.7\n1 0 obj\n%%EOF\n" })).status).toBe(
    415,
  );
  expect(storage.putFile).not.toHaveBeenCalled();
});

it("rejects a structurally active PDF before storing it", async () => {
  const { storage, send } = transport();
  const bytes = await readFile(new URL("./fixtures/javascript-object-stream.pdf", import.meta.url));
  expect((await send(roundUpload, { ...upload, body: bytes })).status).toBe(415);
  expect(storage.putFile).not.toHaveBeenCalled();
});

it("stages only bundled demo samples, with no client-provided bytes and no stored object", async () => {
  const { repo, storage, send } = transport("demo");
  const options = { method: "POST", headers: { origin } };
  const base = "roundId=" + roundId + "&sample=";
  expect((await send(roundUpload, upload)).status).toBe(403);
  expect((await send(base + "proposal", upload)).status).toBe(403);
  expect((await send(base + "unknown", options)).status).toBe(400);
  expect(storage.putFile).not.toHaveBeenCalled();
  for (const sample of ["proposal", "budget", "revised-budget"]) {
    const bundled = readDemoPdf(sample);
    const res = await send(base + sample, options);
    expect(res.status).toBe(201);
    expect(repo.register).toHaveBeenLastCalledWith(
      actor,
      { workspaceSlug: workspace, roundId },
      {
        filename: bundled?.filename,
        sample,
        byteLength: bundled?.bytes.byteLength,
      },
    );
  }
  expect(storage.prepareFile).not.toHaveBeenCalled();
  expect(storage.putFile).not.toHaveBeenCalled();
});

it("stops before writing when the workspace has too many unattached files", async () => {
  const { repo, storage, send } = transport();
  repo.register.mockResolvedValueOnce({ status: "capped" });
  expect((await send(roundUpload, upload)).status).toBe(429);
  expect(storage.putFile).not.toHaveBeenCalled();
});

it("reports a rejected object write and removes the reserved row", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  const { repo, storage, send } = transport();
  storage.putFile.mockRejectedValueOnce(new Error("private storage failure"));

  const response = await send(roundUpload, upload);

  expect(response.status).toBe(503);
  expect(await response.text()).toBe("");
  expect(repo.discard).toHaveBeenCalledWith(actor, { workspaceSlug: workspace, id: pdf.id });
  expect(storage.deleteFile).toHaveBeenCalledWith(reference.objectKey);
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "server",
    operation: "application-pdf.store",
    errorType: "Error",
  });
});

it.each([
  { failure: "discard", operation: "application-pdf.discard" },
  { failure: "cleanup", operation: "application-pdf.cleanup" },
])("reports a failed $failure after a rejected object write", async ({ failure, operation }) => {
  const report = vi.fn();
  setErrorReporter(report);
  const { repo, storage, send } = transport();
  storage.putFile.mockRejectedValueOnce(new Error("private storage failure"));
  const cleanup = failure === "discard" ? repo.discard : storage.deleteFile;
  cleanup.mockRejectedValueOnce(new Error("private rollback failure"));

  expect((await send(roundUpload, upload)).status).toBe(503);
  expect(cleanup).toHaveBeenCalledOnce();
  expect(storage.deleteFile).toHaveBeenCalledTimes(failure === "discard" ? 0 : 1);
  expect(report.mock.calls).toEqual([
    [{ surface: "server", operation: "application-pdf.store", errorType: "Error" }],
    [{ surface: "server", operation, errorType: "Error" }],
  ]);
});

it("keeps the object when the reserved row is still registered", async () => {
  const { repo, storage, send } = transport();
  storage.putFile.mockRejectedValueOnce(new Error("unavailable"));
  repo.discard.mockResolvedValueOnce(false);
  expect((await send(roundUpload, upload)).status).toBe(503);
  expect(storage.deleteFile).not.toHaveBeenCalled();
});

it("reads bytes through the addressed case or assignment and serves a private inline PDF", async () => {
  const { repo, storage, send } = transport();
  expect((await send("assignmentId=" + id + "&id=" + id)).status).toBe(404);
  expect(storage.readFile).not.toHaveBeenCalled();
  expect(repo.forManager).not.toHaveBeenCalled();
  const opened = await send("applicationId=" + roundId + "&id=" + id);
  expect(opened.status).toBe(200);
  expect(opened.headers.get("content-type")).toBe("application/pdf");
  expect(opened.headers.get("content-disposition")).toContain("inline;");
  expect(opened.headers.get("cache-control")).toBe("private, no-store");
  expect(storage.readFile).toHaveBeenCalledExactlyOnceWith(reference);
  const bundled = readDemoPdf("budget");
  assert(bundled);
  repo.forManager.mockResolvedValueOnce({
    filename: bundled.filename,
    sample: "budget" as const,
    byteLength: bundled.bytes.byteLength,
  });
  const sample = await send("applicationId=" + roundId + "&id=" + id);
  expect(sample.status).toBe(200);
  expect(new Uint8Array(await sample.arrayBuffer())).toEqual(new Uint8Array(bundled.bytes));
  expect(storage.readFile).toHaveBeenCalledOnce();
});

it("refuses excess uploads before reading and keeps other handlers available", async () => {
  const { send, storage } = transport();
  const writing = new AbortController();
  const stored = once(writing.signal, "abort");
  storage.putFile.mockImplementation(async () => {
    await stored;
  });
  const admitted = [send(roundUpload, upload), send(roundUpload, upload)];
  try {
    await vi.waitFor(() => expect(storage.putFile).toHaveBeenCalledTimes(2));
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) =>
      controller.close(),
    );
    const excess = {
      ...upload,
      body: new ReadableStream({ pull }, { highWaterMark: 0 }),
      duplex: "half",
    };
    expect((await send(roundUpload, excess)).status).toBe(503);
    expect(pull).not.toHaveBeenCalled();
    expect((await transport().send(roundUpload, upload)).status).toBe(201);
  } finally {
    writing.abort();
    await Promise.all(admitted);
  }
  expect((await send(roundUpload, upload)).status).toBe(201);
});

it("cancels a disconnected body and makes capacity available again", async () => {
  const { send, storage } = transport();
  const pull = vi.fn();
  const abort = new AbortController();
  const cancel = vi.fn();
  const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
  const init = { ...upload, body, signal: abort.signal, duplex: "half" };
  const stalled = send(roundUpload, init);
  await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());
  abort.abort();
  expect((await stalled).status).toBe(408);
  expect(cancel).toHaveBeenCalledOnce();
  expect(storage.putFile).not.toHaveBeenCalled();
  expect((await send(roundUpload, upload)).status).toBe(201);
});

it.each([
  ["terminated", "kill -KILL $$", 503],
  ["over its output limit", "exec /bin/dd if=/dev/zero bs=1048576 count=3", 415],
] as const)("recovers from an inspector %s", async (_reason, command, status) => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-test-"));
  const stub = join(dir, "pdfinfo");
  const { send, storage } = transport("standard", dir + ":" + (process.env.PATH ?? ""));
  try {
    await writeFile(stub, "#!/bin/sh\n" + command + "\n", { mode: 0o700 });
    expect((await send(roundUpload, upload)).status).toBe(status);
    expect(storage.putFile).not.toHaveBeenCalled();
    await rm(stub);
    expect((await send(roundUpload, upload)).status).toBe(201);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("kills the inspector and answers 408 when the client disconnects during inspection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-test-"));
  const { send, storage } = transport("standard", dir);
  try {
    await writeFile(join(dir, "pdfinfo"), "#!/bin/sh\nexec /bin/sleep 30\n", { mode: 0o700 });
    const abort = new AbortController();
    const started = performance.now();
    const pending = send(roundUpload, { ...upload, signal: abort.signal });
    setTimeout(() => abort.abort(), 200);
    expect((await pending).status).toBe(408);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(storage.putFile).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
