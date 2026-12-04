import { expect, it } from "vite-plus/test";

import {
  localPersona,
  localPersonCookie,
  localPersonas,
  readLocalPersonCookie,
} from "./local-personas";

it.each(localPersonas)("selects the $id persona from the development cookie", (persona) => {
  const cookie = `${localPersonCookie}=${persona.id}`;
  expect(localPersona(readLocalPersonCookie(cookie))).toBe(persona);
});

it.each([null, `${localPersonCookie}=unknown`])(
  "selects the manager when the cookie has no known persona (%j)",
  (cookie) => {
    expect(localPersona(readLocalPersonCookie(cookie)).id).toBe("manager");
  },
);
