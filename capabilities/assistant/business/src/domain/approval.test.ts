import { expect, it } from "vite-plus/test";

import { groupActions, soloApprovalTools, writeBatchCap } from "./approval";
import { newAction, initialState, publicState, stopActions } from "./state";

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

it("keeps a committed delivery observable under the same identity across consent-stop reads", () => {
  const invitation = action("invite_reviewer");
  invitation.delivery = { assignmentId: "A", kind: "invitation", messageId: "M" };
  invitation.status = "delivering";
  const state = initialState();
  state.groups.push({ id: "group", actions: [invitation] });
  stopActions(state);
  expect(invitation).toMatchObject({
    status: "stopped",
    deliveryAttempt: { id: invitation.id },
    result: { delivery: "unconfirmed" },
  });
  stopActions(state);
  expect(invitation.deliveryAttempt?.id).toBe(invitation.id);
  expect(publicState(state, true).pendingDelivery).toBe(true);
  delete invitation.deliveryAttempt;
  expect(publicState(state, true).pendingDelivery).toBeUndefined();
});
