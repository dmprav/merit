import { render as renderBase, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect, it } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { Disclosure } from "../../components/disclosure/disclosure";
import {
  ReferencePane,
  ReferenceWorkspace,
  WorkPane,
} from "../reference-workspace/reference-workspace";
import { Timeline, TimelineEntry } from "../timeline/timeline";
import { Section } from "./sections";

const render = (ui: ReactElement) =>
  renderBase(ui, {
    wrapper: ({ children }) => <MessagesProvider messages={{}}>{children}</MessagesProvider>,
  });

// The reviewer's earlier assessment versions (reviews-web reviewer-assessment.tsx EarlierVersions)
// render a Disclosure straight in the work pane, outside any Section.
it("nests timeline entries one level under a disclosure placed directly in a pane", () => {
  render(
    <ReferenceWorkspace>
      <ReferencePane label="Submission">
        <p>Answers</p>
      </ReferencePane>
      <WorkPane label="Assessment">
        <Disclosure title="History" defaultExpanded>
          <Timeline label="History">
            <TimelineEntry title="Version 1" />
          </Timeline>
        </Disclosure>
      </WorkPane>
    </ReferenceWorkspace>,
  );

  expect(screen.getByRole("heading", { name: "History", level: 3 })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Version 1", level: 4 })).toBeVisible();
});

it("keeps a section inside a page-level disclosure below the disclosure heading", () => {
  render(
    <Disclosure title="Earlier" defaultExpanded>
      <Section title="Run 1">
        <p>Summary</p>
      </Section>
    </Disclosure>,
  );

  expect(screen.getByRole("heading", { name: "Earlier", level: 3 })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Run 1", level: 4 })).toBeVisible();
});
