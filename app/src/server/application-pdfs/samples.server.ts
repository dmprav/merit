import { Buffer } from "node:buffer";

import { pdfSampleSchema } from "@merit/applications/domain";

import budget from "./samples/budget.pdf?inline";
import proposal from "./samples/proposal.pdf?inline";
import revisedBudget from "./samples/revised-budget.pdf?inline";

const samples = {
  proposal: { filename: "Workshop Saturdays proposal.pdf", data: proposal },
  budget: { filename: "Workshop Saturdays budget.pdf", data: budget },
  "revised-budget": { filename: "Workshop Saturdays revised budget.pdf", data: revisedBudget },
} as const;

export const readDemoPdf = (name: string | null) => {
  const key = pdfSampleSchema.safeParse(name);
  if (!key.success) {
    return null;
  }
  const { filename, data } = samples[key.data];
  return {
    sample: key.data,
    filename,
    bytes: Buffer.from(data.slice(data.indexOf(",") + 1), "base64"),
  };
};
