import { expect, it } from "vite-plus/test";

import { pdfSampleNames, pdfSampleFiles } from "@merit/applications/domain";

import { readDemoPdf } from "./samples.server";

it.each(pdfSampleNames)(
  "records the %s sample's byte length as the bundled file has it",
  (sample) => {
    const bundled = readDemoPdf(sample);

    expect(bundled).not.toBeNull();
    expect(bundled?.bytes.byteLength).toBe(pdfSampleFiles[sample].byteLength);
  },
);
