import { test, expect } from "@merit/test-support/browser";

test("development tools explain real sign-in without exposing fixture controls", async ({
  page,
}) => {
  await page.goto("/app/sign-in");
  await page.getByRole("button", { name: "Open TanStack Devtools", exact: true }).click();
  const panel = page.getByRole("region", { name: "Merit development tools" });

  await expect(panel).toContainText("Authentication: Clerk");
  await expect(panel).toContainText("vp run dev:workspace");
  await expect(panel.getByRole("group", { name: "Local identity" })).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "Organization administration" })).toBeVisible();
});
