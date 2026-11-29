import { readCookie } from "./cookies";

export const localPersonCookie = "merit-local-person";

export const localPersonas = [
  { id: "manager", name: "Dana Reed", email: "dana@example.test" },
  { id: "reviewer", name: "Robin Ellis", email: "reviewer@example.test" },
  { id: "operator", name: "Merit operator", email: "operator@example.test" },
  { id: "recipient", name: "Invitation recipient", email: "recipient@example.test" },
] as const;

export const defaultLocalPersona = localPersonas[0];

export const localPersona = (id: string | undefined) =>
  localPersonas.find((person) => person.id === id) ?? defaultLocalPersona;

export const readLocalPersonCookie = (cookies: string | null) =>
  readCookie(cookies, localPersonCookie);
