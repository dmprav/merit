import { expect, it } from "vite-plus/test";

import { groupActions, soloApprovalTools, writeBatchCap } from "./approval.server";
import { newAction } from "./state";

const action = (name: string) =>
  newAction({
    name,
    input: {},
    targets: [{ kind: "application", id: name, label: name, version: "1" }],
    effects: [`${name} effect`],
  });

it("splits a step into one group per tool and isolates a high-impact action", () => {
  const groups = groupActions([
    action("invite_reviewer"),
    action("invite_reviewer"),
    action("delete_application"),
    action("edit_application"),
  ]);
  expect(groups.map((group) => group.map((item) => item.preview.name))).toEqual([
    ["invite_reviewer", "invite_reviewer"],
    ["delete_application"],
    ["edit_application"],
  ]);
  expect(soloApprovalTools.has("record_committee_decision")).toBe(true);
});

it("caps an ordinary batch and keeps each delete alone", () => {
  const invites = Array.from({ length: writeBatchCap + 1 }, () => action("update_contact"));
  expect(groupActions(invites).map((group) => group.length)).toEqual([writeBatchCap, 1]);
  const deletes = [action("delete_application"), action("delete_application")];
  expect(groupActions(deletes)).toHaveLength(2);
});
