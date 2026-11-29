import { expect, it } from "vite-plus/test";

import { allowsLocalWorkspaceRequest, localProvisioningIdentity } from "./local-workspace.server";

it("selects the seeded reviewer independently of the invitation recipient", () => {
  const request = (person: string) =>
    new Request("http://127.0.0.1:3000/app", {
      headers: { cookie: `merit-local-person=${person}` },
    });

  expect(localProvisioningIdentity(request("reviewer"))).toEqual({
    actor: { clerkUserId: "local_reviewer" },
    operator: false,
    emails: ["reviewer@example.test"],
    displayName: "Robin Ellis",
  });
  expect(localProvisioningIdentity(request("recipient"))?.actor.clerkUserId).toBe(
    "local_recipient",
  );
  expect(localProvisioningIdentity(request("unknown"))).toBeUndefined();
});

it("only accepts loopback requests and same-origin browser calls", () => {
  const url = "http://127.0.0.1:3000/app";

  expect(allowsLocalWorkspaceRequest(new Request(url))).toBe(true);
  expect(
    allowsLocalWorkspaceRequest(new Request(url, { headers: { Origin: "http://127.0.0.1:3000" } })),
  ).toBe(true);

  for (const origin of [
    "null",
    "",
    "https://evil.example",
    "http://127.0.0.1:4000",
    "https://127.0.0.1:3000",
  ]) {
    expect(allowsLocalWorkspaceRequest(new Request(url, { headers: { Origin: origin } }))).toBe(
      false,
    );
  }

  for (const host of ["example.com", "localhost.example.com", "192.168.1.1"]) {
    expect(allowsLocalWorkspaceRequest(new Request(`http://${host}/app`))).toBe(false);
  }
});
