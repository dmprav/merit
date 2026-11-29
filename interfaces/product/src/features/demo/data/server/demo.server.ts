import { setCookie } from "@tanstack/react-start/server";

import type { DemoServices } from "../../contracts";

export const startDemoSession = async (
  data: Parameters<DemoServices["start"]>[0],
  context: { demo: Pick<DemoServices, "start">; secureCookies: boolean },
) => {
  const { state, cookie } = await context.demo.start(data);
  if (cookie) {
    setCookie("merit-demo-session", cookie.token, {
      httpOnly: true,
      secure: context.secureCookies,
      sameSite: "lax",
      path: "/",
      expires: cookie.expiresAt,
    });
  }
  return state;
};
