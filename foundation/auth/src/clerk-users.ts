import { z } from "zod";

import { AuthenticationError } from "@merit/identity";

const clerkUserSchema = z.object({
  id: z.string(),
  banned: z.boolean(),
  locked: z.boolean(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  username: z.string().nullable(),
  email_addresses: z.array(
    z.object({
      email_address: z.string(),
      verification: z.object({ status: z.string() }).nullish(),
    }),
  ),
});

const readProfile = async (secretKey: string, clerkUserId: string) => {
  const response = await fetch(
    `https://api.clerk.com/v1/users/${encodeURIComponent(clerkUserId)}`,
    {
      headers: { Authorization: `Bearer ${secretKey}`, "Clerk-API-Version": "2026-05-12" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  ).catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined);
    throw new AuthenticationError("unavailable");
  }

  const result = clerkUserSchema.safeParse(await response.json().catch(() => undefined));
  if (!result.success || result.data.id !== clerkUserId) {
    throw new AuthenticationError("unavailable");
  }
  const user = result.data;
  return {
    verifiedEmails:
      user.banned || user.locked
        ? []
        : user.email_addresses
            .filter((email) => email.verification?.status === "verified")
            .map((email) => email.email_address.toLowerCase()),
    displayName:
      [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || null,
  };
};

/** One lazy attempt per request and verified subject. A fresh request can retry a failure. */
export const createClerkProfileReader = (secretKey: string, clerkUserId: string) => {
  let profile: ReturnType<typeof readProfile> | undefined;
  return () => (profile ??= readProfile(secretKey, clerkUserId));
};
