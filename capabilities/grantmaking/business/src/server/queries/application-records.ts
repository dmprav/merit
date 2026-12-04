import type { z } from "zod";

import type { Database, Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import { reviewIdSchema } from "@merit/reviews/domain";

import { applicationReadInput } from "../../api/queries/reading";
import {
  readWorkingRevision,
  readReviewRequest,
  readAssessmentVersion,
  readWithdrawalReviews,
} from "../persistence/queries/application-records";
import { readAuthorizedApplicationCase } from "../persistence/queries/reading";
import { grantRead } from "./read";

type Address = z.input<typeof applicationReadInput>;

const applicationRecord =
  <Input extends Address, Value>(
    schema: z.ZodType<Input, Input>,
    read: (tx: Transaction, input: Input) => Promise<Value | undefined>,
  ) =>
  (db: Database, actor: Actor, input: Input) =>
    grantRead(db, actor, input, schema, async (tx, request) => {
      const authorized = await readAuthorizedApplicationCase(tx, actor.userId, request);
      const value = authorized && (await read(tx, request));
      return value === undefined
        ? ({ status: "not_found" } as const)
        : ({ status: "ok", value } as const);
    });

export const getWorkingRevision = applicationRecord(applicationReadInput, (tx, { applicationId }) =>
  readWorkingRevision(tx, applicationId),
);

export const getReviewRequest = applicationRecord(
  applicationReadInput.extend({ requestId: reviewIdSchema }),
  (tx, { applicationId, requestId }) => readReviewRequest(tx, applicationId, requestId),
);

export const getAssessmentVersion = applicationRecord(
  applicationReadInput.extend({ assessmentId: reviewIdSchema }),
  (tx, { applicationId, assessmentId }) => readAssessmentVersion(tx, applicationId, assessmentId),
);

export const getWithdrawalReviews = applicationRecord(
  applicationReadInput,
  (tx, { applicationId }) => readWithdrawalReviews(tx, applicationId),
);
