import { fn } from "storybook/test";

import type * as actual from "../contacts.functions";

export const readContacts = fn<
  (...args: Parameters<typeof actual.readContacts>) => ReturnType<typeof actual.readContacts>
>(async () => {
  throw new Error("Configure readContacts in the story");
});
export const readContact = fn<
  (...args: Parameters<typeof actual.readContact>) => ReturnType<typeof actual.readContact>
>(async () => {
  throw new Error("Configure readContact in the story");
});
export const saveContact = fn<
  (...args: Parameters<typeof actual.saveContact>) => ReturnType<typeof actual.saveContact>
>(async () => {
  throw new Error("Configure saveContact in the story");
});

export const readContactApplications = fn<
  (
    ...args: Parameters<typeof actual.readContactApplications>
  ) => ReturnType<typeof actual.readContactApplications>
>(async () => {
  throw new Error("Configure readContactApplications in the story");
});
