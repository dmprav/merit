import {
  applicationPdfSchema,
  pdfSampleFiles,
  type ApplicationPdf,
  type PdfSample,
} from "@merit/applications/domain";

import type { encodeRoundOverview } from "../../domain/encoding";
import { applicationRecordSchema } from "../../domain/model";
import { shiftCalendarDate, shiftInstant } from "../dated-example";
import { exampleApplications } from "../example-labels";
import type { getExampleRound } from "../get-example-round";
import {
  exampleWorkshopMaterialRecordedAt,
  exampleWorkshopOriginalRequest,
  exampleWorkshopPdfSamples,
} from "./example-workshop-saturdays";

/**
 * The PDFs Tomás Byrne attached to Workshop Saturdays, dated with the material version each came
 * with. Each bundled sample is one uploaded file whose ID `newId` generates for the workspace; a
 * version lists the files it attached, so the proposal that carries across the revision keeps its
 * ID and only the budget changes.
 */
export const exampleWorkshopPdfs = (days: number, newId: () => string) => {
  const original = shiftInstant(new Date(exampleWorkshopMaterialRecordedAt.original), days);
  const revised = shiftInstant(new Date(exampleWorkshopMaterialRecordedAt.revised), days);

  const upload = (sample: PdfSample, recordedAt: Date) => ({ id: newId(), sample, recordedAt });

  const uploaded = {
    proposal: upload("proposal", original),
    budget: upload("budget", original),
    "revised-budget": upload("revised-budget", revised),
  } satisfies Record<PdfSample, unknown>;

  const attached = (samples: readonly PdfSample[]) =>
    samples.map((sample) =>
      applicationPdfSchema.parse({ id: uploaded[sample].id, ...pdfSampleFiles[sample] }),
    );

  return {
    /** Every uploaded file, once, for the rows to insert. */
    files: Object.values(uploaded),
    original: attached(exampleWorkshopPdfSamples.original),
    revised: attached(exampleWorkshopPdfSamples.revised),
  };
};

/**
 * Workshop Saturdays as Tomás Byrne first recorded it, before the free venue fell through: the
 * example's current application at version 1, with the original request and the first PDFs.
 */
export const exampleWorkshopOriginalMaterial = (
  example: ReturnType<typeof getExampleRound>,
  content: ReturnType<typeof encodeRoundOverview>["applications"][number],
  pdfs: ApplicationPdf[],
  days: number,
) => {
  const source = example.applications.find(
    (item) => item.id === exampleApplications.workshopSaturdays,
  );
  if (!source?.submission) {
    throw new Error("Missing Workshop Saturdays example submission.");
  }
  return applicationRecordSchema.parse({
    ...source,
    id: content.id,
    version: 1,
    requested: exampleWorkshopOriginalRequest,
    contactId: content.contactId,
    reviews: {
      ...content.reviews,
      requests: content.reviews.requests.filter((request) => request.applicationVersion === 1),
    },
    summary: "12 group repair workshops, with 27 expressions of interest and a free venue.",
    submission: {
      ...source.submission,
      version: 1,
      submittedOn: shiftCalendarDate("2027-01-08", days),
      pdfs,
      answers: source.submission.answers.map((answer) =>
        answer.question === "Revised venue and funding request"
          ? {
              ...answer,
              question: "Venue and funding request",
              response:
                "A free venue is available for our 12 workshops. We request €18,000 for facilitators, coordination, materials and participant support.",
            }
          : answer.question === "Submitted budget breakdown (EUR)"
            ? {
                ...answer,
                response: answer.response
                  .split("\n")
                  .filter((line) => !line.startsWith("Replacement venue"))
                  .join("\n"),
              }
            : answer,
      ),
    },
    evidence: [
      {
        version: 1,
        passage:
          "We request €18,000 for 12 workshops. A free venue is available and 27 people have expressed interest.",
      },
    ],
    managerRecommendation: null,
    attention: [],
  });
};
