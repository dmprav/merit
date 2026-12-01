import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { MessagesProvider } from "@merit/i18n";
import { Button } from "@merit/ui/button";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { TextField } from "@merit/ui/text-field";

import { RetainedDraftNotice, SavedValue } from "./retained-draft";

const meta = {
  title: "Patterns/Conflict recovery",
  component: RetainedDraftNotice,
  subcomponents: { SavedValue },
  decorators: [
    (Story) => (
      <MessagesProvider messages={{}}>
        <Reading prose={false}>
          <Story />
        </Reading>
      </MessagesProvider>
    ),
  ],
} satisfies Meta<typeof RetainedDraftNotice>;

export default meta;

const RetainedDraftExample = () => {
  const [discarded, setDiscarded] = useState(false);
  return (
    <Stack gap={4}>
      {discarded ? (
        <p role="status">Retained draft discarded.</p>
      ) : (
        <RetainedDraftNotice
          title="Unsaved assessment"
          message="Your access ended before this draft could save. Copy your text to keep it."
          textToCopy="Strong community leadership and a practical local delivery plan."
          onDiscard={() => setDiscarded(true)}
        >
          <p>Strong community leadership and a practical local delivery plan.</p>
        </RetainedDraftNotice>
      )}
      {discarded && (
        <Inline>
          <Button variant="secondary" onPress={() => setDiscarded(false)}>
            Reset example
          </Button>
        </Inline>
      )}
    </Stack>
  );
};

export const SavedFieldComparison: StoryObj = {
  parameters: { controls: { disable: true } },
  render: () => (
    <Stack gap={3}>
      <TextField label="Project title" defaultValue="Workshop Saturdays (revised)" />
      <SavedValue label="Latest saved value">Workshop Saturdays</SavedValue>
    </Stack>
  ),
};

export const RetainedDraft: StoryObj = {
  parameters: { controls: { disable: true } },
  render: () => <RetainedDraftExample />,
};
