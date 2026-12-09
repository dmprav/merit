import { useTranslation } from "react-i18next";

import type { IntakeApplication } from "@merit/applications/domain";
import { Reading } from "@merit/ui/layout";
import { Section, Sections } from "@merit/ui/sections";

/**
 * Shared reading of authorized applicant material, one section per answer; callers own the source
 * and the heading above it, and the frame sets the answers' level and boundary.
 */
export const SubmissionAnswers = ({
  answers,
}: {
  answers: NonNullable<IntakeApplication["submission"]>["answers"];
}) => {
  const { t } = useTranslation("applicationIntake");

  // Material not yet entered leaves no empty set behind to space the submission apart.
  return answers.length === 0 ? null : (
    <Sections>
      {answers.map((answer) => (
        <Section key={answer.questionId} title={answer.question || t("intake.untitledQuestion")}>
          <Reading as="p">{answer.response}</Reading>
        </Section>
      ))}
    </Sections>
  );
};
