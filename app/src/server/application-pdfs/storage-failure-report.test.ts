import { afterEach, expect, it, vi } from "vite-plus/test";

import { setErrorReporter } from "@merit/telemetry/errors";

import { createApplicationPdfHttp } from "./http.server";
import { readDemoPdf } from "./samples.server";

const origin = "https://merit.example";
const workspace = "alder";
const id = "cd1a7e38-7457-4c84-97d7-a53120949e31";
const pdf = { id, filename: "Budget.pdf", byteLength: 25 };
const reference = { objectKey: "files/" + id, byteLength: 25, sha256: "0".repeat(64) };
const actor = { userId: "manager" };

afterEach(() => {
  setErrorReporter(null);
});

const uploadWith = async (discard: () => Promise<boolean>) => {
  const repo = {
    uploadAccess: vi.fn(async () => "standard" as const),
    register: vi.fn(async () => ({ status: "saved" as const, pdf })),
    discard: vi.fn(discard),
    forManager: vi.fn(async () => null),
    forReviewer: vi.fn(async () => null),
  };
  const storage = {
    prepareFile: vi.fn(() => reference),
    putFile: vi.fn(async () => {
      throw new Error("Private file storage is not configured.");
    }),
    deleteFile: vi.fn(async () => undefined),
    readFile: vi.fn(async () => new Uint8Array(25)),
  };
  const response = await createApplicationPdfHttp(storage)(
    new Request(origin + "/api/application-pdfs/alder?roundId=01h000000000&filename=Budget.pdf", {
      method: "POST",
      headers: { origin, "content-type": "application/pdf" },
      body: new Uint8Array(readDemoPdf("budget")!.bytes),
    }),
    workspace,
    origin,
    async () => ({ status: "authenticated", actor }),
    repo,
  );
  return { response, storage };
};

it("reports an object storage write failure instead of only answering 503", async () => {
  const report = vi.fn();
  setErrorReporter(report);

  const { response, storage } = await uploadWith(async () => true);

  expect(response.status).toBe(503);
  expect(storage.putFile).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ surface: "server", errorType: "Error" }),
  );
});

it("reports when the reserved row cannot be discarded after a failed write", async () => {
  const report = vi.fn();
  setErrorReporter(report);

  const { response } = await uploadWith(async () => {
    throw new Error("database unavailable");
  });

  expect(response.status).toBe(503);
  expect(report.mock.calls.length).toBeGreaterThanOrEqual(2);
});
