import { Reading, Stack } from "@merit/ui/layout";
import { Text } from "@merit/ui/text";

type CriterionEntry = { title: string; description?: string | null };

/** A round's assessment criteria as entries: each title with its description beneath. */
export const CriteriaEntries = ({ criteria }: { criteria: readonly CriterionEntry[] }) => (
  <Stack as="dl" gap={3}>
    {criteria.map((criterion, index) => (
      <Stack key={index} gap={1}>
        <dt>
          <Reading>
            <Text variant="emphasis">{criterion.title}</Text>
          </Reading>
        </dt>
        {criterion.description && (
          <dd>
            <Reading as="p">{criterion.description}</Reading>
          </dd>
        )}
      </Stack>
    ))}
  </Stack>
);
