import { expect, it } from "vite-plus/test";

import { creationStorage } from "./storage";

const stored = {
  requestId: "request-1",
  title: "Community meals",
  body: "",
  amount: "",
  meetingDate: "",
  applicant: "",
};

it("parses drafts stored before the round was kept and keeps a stored round", () => {
  expect(creationStorage.parse(stored)).toEqual(stored);
  expect(creationStorage.parse({ ...stored, roundId: "round-1" })).toEqual({
    ...stored,
    roundId: "round-1",
  });
});
