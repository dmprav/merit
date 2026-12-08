import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vite-plus/test";

import { Messages } from "../../messages";
import { SubmissionAnswers } from "./submission-answers";

const answer = (questionId: string, question: string, response: string) => ({
  questionId,
  question,
  response,
});

it("reads each answer as a section headed by its question, naming an untitled one", () => {
  render(
    <SubmissionAnswers
      answers={[
        answer("purpose", "Project overview", "Weekly shared meals."),
        answer("untitled", "", "Volunteer workshops."),
      ]}
    />,
    { wrapper: Messages },
  );

  const overview = screen.getByRole("region", { name: "Project overview" });
  expect(within(overview).getByText("Weekly shared meals.")).toBeVisible();
  const untitled = screen.getByRole("region", { name: "Untitled section" });
  expect(within(untitled).getByText("Volunteer workshops.")).toBeVisible();
  expect(overview.closest("[data-sections]")).toBe(untitled.closest("[data-sections]"));
});

it("leaves nothing behind before any material is entered", () => {
  const { container } = render(<SubmissionAnswers answers={[]} />, { wrapper: Messages });

  expect(container).toBeEmptyDOMElement();
});
