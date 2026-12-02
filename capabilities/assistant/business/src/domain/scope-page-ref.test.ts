import { expect, it } from "vite-plus/test";

import { readGate, seedIds } from "./scope";

// Product record pages use canonical `<title-slug>-<publicId>` refs (interfaces/product
// resourceRef, productLinks.application). Attaching such a page should put its record in scope.
it("seeds the record of an attached page whose path uses the product's canonical ref", () => {
  const page = "/app/alder/applications/community-garden-k7m2p9x4n6rt";
  const scope = seedIds("Summarize this application", page);
  expect(scope).toEqual(["k7m2p9x4n6rt"]);
  expect(
    readGate({ scope, bodyReads: 0 }, "get_application", { applicationId: "k7m2p9x4n6rt" }),
  ).toBe("allow");
});

it("treats the same canonical ref the same way in the message and in the page", () => {
  const ref = "/app/alder/applications/community-garden-k7m2p9x4n6rt";
  expect(seedIds("Summarize this application", ref)).toEqual(seedIds(`Summarize ${ref}`));
});
