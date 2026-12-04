import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import type { AssistantCommand } from "@merit/assistant/wire";
import { privateKey } from "@merit/query";

import { grantWorkQueryKey } from "../../../shared/grant-work-query-key";

const settings = z.object({
  enabled: z.boolean(),
  configured: z.boolean(),
  reviewConfigured: z.boolean().optional(),
  provider: z.string(),
  model: z.string().nullable(),
});

const request = async (
  slug: string,
  command: Extract<AssistantCommand, { action: "settings" | "set_consent" }>,
  signal?: AbortSignal,
) => {
  const response = await fetch(`/api/assistant/${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal,
  });
  if (!response.ok) {
    throw new Error("Merit AI settings are unavailable.");
  }
  return settings.parse(await response.json());
};

export const meritAiSettingsOptions = (slug: string) =>
  queryOptions({
    queryKey: [...privateKey, "workspace", slug, "merit-ai-settings"],
    queryFn: ({ signal }) => request(slug, { action: "settings" }, signal),
    staleTime: 0,
  });

export const setMeritAiConsent = async (client: QueryClient, slug: string, enabled: boolean) => {
  const updated = await request(slug, { action: "set_consent", enabled });
  await client.cancelQueries({ queryKey: meritAiSettingsOptions(slug).queryKey });
  client.setQueryData(meritAiSettingsOptions(slug).queryKey, updated);
  await client.invalidateQueries({ queryKey: grantWorkQueryKey(slug) });
  return updated;
};
