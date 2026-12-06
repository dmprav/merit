import { expect, it } from "vite-plus/test";

import { pdfSampleNames, pdfSampleFiles } from "@merit/applications/domain";

import { readDemoPdf } from "./samples.server";

it.each(pdfSampleNames)(
  "records the %s sample's filename and byte length as the bundled file has them",
  (sample) => {
    const bundled = readDemoPdf(sample);

    expect(bundled).not.toBeNull();
    expect({ filename: bundled?.filename, byteLength: bundled?.bytes.byteLength }).toEqual(
      pdfSampleFiles[sample],
    );
  },
);
