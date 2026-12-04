import { assistantCommandSchema, type AssistantCommand } from "@merit/assistant/wire";
import type { Actor, Identity } from "@merit/identity";
import { workspaceSlugSchema } from "@merit/organizations/api";

import { readBoundedBody } from "../http/bounded-body.server";

const privateHeaders = { "Cache-Control": "private, no-store" };

export const assistantJson = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: privateHeaders });

const readCommand = async (request: Request) => {
  if (!request.body) {
    return null;
  }
  try {
    const read = await readBoundedBody(request.body, 96 * 1024);
    if (read.status !== "ok") {
      return null;
    }
    const json = new TextDecoder("utf-8", { fatal: true }).decode(read.body);
    return assistantCommandSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
};

export const handleAssistantHttp = async (
  request: Request,
  workspace: string,
  origin: string,
  currentIdentity: () => Promise<Identity>,
  dispatch: (
    actor: Actor,
    workspace: string,
    command: AssistantCommand,
    signal: AbortSignal,
  ) => Promise<Response>,
) => {
  if (request.method !== "POST") {
    return assistantJson({ status: "method_not_allowed" }, 405);
  }
  if (request.headers.get("origin") !== origin) {
    return assistantJson({ status: "forbidden" }, 403);
  }
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  ) {
    return assistantJson({ status: "unsupported_media_type" }, 415);
  }
  if (!workspaceSlugSchema.safeParse(workspace).success) {
    return assistantJson({ status: "not_found" }, 404);
  }
  const identity = await currentIdentity();
  if (identity.status !== "authenticated") {
    return assistantJson({ status: identity.status }, identity.status === "signed_out" ? 401 : 503);
  }
  const input = await readCommand(request);
  if (!input) {
    return assistantJson({ status: "invalid_input" }, 400);
  }
  if (input.action === "start" && input.page !== undefined) {
    const path = URL.parse(input.page, origin);
    const root = `/app/${workspace}`;
    if (
      !path ||
      path.origin !== origin ||
      path.pathname !== input.page ||
      !(path.pathname === root || path.pathname.startsWith(root + "/"))
    ) {
      return assistantJson({ status: "invalid_page" }, 400);
    }
  }
  return dispatch(identity.actor, workspace, input, request.signal);
};
