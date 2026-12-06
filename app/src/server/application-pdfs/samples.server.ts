import { Buffer } from "node:buffer";

import { pdfSampleFiles, pdfSampleSchema } from "@merit/applications/domain";

import budget from "./samples/budget.pdf?inline";
import proposal from "./samples/proposal.pdf?inline";
import revisedBudget from "./samples/revised-budget.pdf?inline";

/** The bundled bytes; each file's name comes from `pdfSampleFiles`, the one place that records it. */
const samples = { proposal, budget, "revised-budget": revisedBudget } as const;

export const readDemoPdf = (name: string | null) => {
  const key = pdfSampleSchema.safeParse(name);
  if (!key.success) {
    return null;
  }
  const data = samples[key.data];
  return {
    sample: key.data,
    filename: pdfSampleFiles[key.data].filename,
    bytes: Buffer.from(data.slice(data.indexOf(",") + 1), "base64"),
  };
};
