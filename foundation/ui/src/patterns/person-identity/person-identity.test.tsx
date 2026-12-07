import { render as renderBase, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect, it } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import {
  ReferencePane,
  ReferenceWorkspace,
  WorkPane,
} from "../reference-workspace/reference-workspace";
import { Section, Sections } from "../sections/sections";
import { PersonIdentity } from "./person-identity";

const render = (ui: ReactElement) =>
  renderBase(ui, {
    wrapper: ({ children }) => <MessagesProvider messages={{}}>{children}</MessagesProvider>,
  });

const reviewers = (toolbar?: ReactElement) => (
  <ReferenceWorkspace>
    <ReferencePane label="Reviews" toolbar={toolbar}>
      <Sections>
        <Section title="Reviewer assessments">
          <PersonIdentity name="Sam Morgan" nameAs="outline" />
        </Section>
      </Sections>
    </ReferencePane>
    <WorkPane label="Application work">
      <p>Notes</p>
    </WorkPane>
  </ReferenceWorkspace>
);

it.each([
  { name: "a reference pane with a toolbar", ui: reviewers(<span>Reference</span>), level: 3 },
  { name: "a reference pane titled in its bar", ui: reviewers(), level: 4 },
])("puts an outline-led name one level below its section in $name", ({ ui, level }) => {
  render(ui);

  expect(screen.getByRole("heading", { name: "Sam Morgan" })).toHaveProperty(
    "tagName",
    `H${level}`,
  );
});

it("keeps a name that introduces nothing as plain text", () => {
  render(<PersonIdentity name="Sam Morgan" />);

  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
});
