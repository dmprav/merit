import { expect, test } from "vite-plus/test";

import { checkSchema } from "../scripts/check-schema";

test("the configured Drizzle schemas match the committed snapshot", async () => {
  await expect(checkSchema()).resolves.toBeUndefined();
});
