import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { WebMessagesProvider } from "../../app/messages";
import { MeritAiSettings } from "./merit-ai-settings";

const renderSettings = () =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <WebMessagesProvider>
        <MeritAiSettings slug="alder" />
      </WebMessagesProvider>
    </QueryClientProvider>,
  );

const provider = { provider: "Anthropic", model: null };

afterEach(() => vi.unstubAllGlobals());

it("allows an administrator to withdraw consent while the provider is unavailable", async () => {
  const settings = { ...provider, configured: false, reviewConfigured: false, enabled: true };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(settings))
    .mockResolvedValueOnce(Response.json({ ...settings, enabled: false }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  renderSettings();

  await user.click(await screen.findByRole("button", { name: "Turn off Merit AI" }));

  expect(fetch).toHaveBeenLastCalledWith(
    "/api/assistant/alder",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "set_consent", enabled: false }),
    }),
  );
  expect(await screen.findByText("A model provider has yet to be configured.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Enable Merit AI" })).toBeDisabled();
});

it("keeps the previous consent setting after a failed save and allows a retry", async () => {
  const settings = { ...provider, configured: true, enabled: false };
  const enable = JSON.stringify({ action: "set_consent", enabled: true });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(settings))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...settings, enabled: true }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  renderSettings();

  await user.click(await screen.findByRole("button", { name: "Enable Merit AI" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Merit couldn’t save the setting. Try again.",
  );
  expect(screen.getByText("Chat and AI reviews are off.")).toBeVisible();
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    "/api/assistant/alder",
    expect.objectContaining({ body: enable }),
  );

  await user.click(screen.getByRole("button", { name: "Enable Merit AI" }));

  expect(fetch).toHaveBeenLastCalledWith(
    "/api/assistant/alder",
    expect.objectContaining({ body: enable }),
  );
  expect(await screen.findByRole("button", { name: "Turn off Merit AI" })).toBeEnabled();
  expect(screen.getByText("Chat and AI reviews are enabled.")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});
