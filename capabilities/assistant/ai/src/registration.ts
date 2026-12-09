import { z } from "zod";

import {
  executionReceipt,
  type AssistantCatalog,
  type AssistantDependency,
  type AssistantExecution,
  type AssistantPreview,
  type AssistantPreviewSource,
  type AssistantReceipt,
  type AssistantReviewOutcome,
  type DeliveryTicket,
} from "@merit/assistant/tools";
import type { WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

import { permitsAll } from "./authority";
import { canonicalJson } from "./canonical-json";
import { describeSuccess, type ProjectEvidence } from "./evidence";
import type { AssistantContext } from "./operations";
import { receipt } from "./receipt";
import type { ToolInput, ToolResult, ToolSuccess } from "./tool-types";
import { prepareWrite } from "./write-preview/preview";
import type { PreviewContext } from "./write-preview/preview-records";

export type Access = Exclude<AssistantDependency["kind"], "assignment">;

export type PreviewStep<Input> = (
  ctx: PreviewContext,
  preview: AssistantPreview,
  dependencies: AssistantDependency[],
  input: Input,
) => void | Promise<void>;

export type WritePreview<Input> = readonly [PreviewStep<Input>, ...PreviewStep<Input>[]];

type ReviewRunOperation<Name extends WorkspaceToolName> = (
  ctx: AssistantContext,
  input: ToolInput<Name>,
  approved: AssistantPreview,
) => Promise<AssistantReviewOutcome | undefined>;

export type AssistantPolicy<Name extends WorkspaceToolName> = {
  access: Access;
  project: ProjectEvidence<Name>;
  preview: WritePreview<ToolInput<Name>> | null;
  description?: string;
  workspaceDiscovery?: true;
  generatedId?: { key: keyof ToolInput<Name> & string; retry: "keep" | "mint" };
  reviewRun?: { read: ReviewRunOperation<Name>; cancel: ReviewRunOperation<Name> };
  onSuccess?: (
    input: ToolInput<Name>,
    result: ToolSuccess<Name>,
    observation: AssistantReceipt,
    preview: AssistantCatalog["preview"],
  ) => AssistantExecution | Promise<AssistantExecution>;
};

type ToolFailure = Exclude<ToolResult<WorkspaceToolName>, { status: "ok" }>;

type ActorTool<Name extends WorkspaceToolName> = {
  name: Name;
  description: string;
  inputSchema: z.ZodType<ToolInput<Name>>;
  executeParsed(
    input: ToolInput<Name>,
  ): Promise<(ToolSuccess<Name> & { reviewerDelivery?: DeliveryTicket }) | ToolFailure>;
};

const providerDefinition = <Name extends WorkspaceToolName>(
  tool: ActorTool<Name>,
  policy: AssistantPolicy<Name>,
) => {
  const generatedKey = policy.generatedId?.key;
  const schema = z.toJSONSchema(tool.inputSchema, { io: "input", unrepresentable: "any" });
  const properties = { ...schema.properties };
  delete properties.workspaceSlug;
  if (generatedKey) {
    delete properties[generatedKey];
  }
  return {
    name: tool.name,
    description: policy.description ?? tool.description,
    inputSchema: {
      ...schema,
      properties,
      required: schema.required?.filter((key) => key !== "workspaceSlug" && key !== generatedKey),
    },
    write: policy.preview !== null,
  };
};

const resolveInput = async <Name extends WorkspaceToolName>(
  ctx: AssistantContext,
  tool: ActorTool<Name>,
  policy: AssistantPolicy<Name>,
  input: Record<string, unknown>,
  source: AssistantPreviewSource | "observe",
) => {
  const { access, generatedId } = policy;
  if (!(await permitsAll(ctx, [{ kind: access }]))) {
    return { error: "forbidden" } as const;
  }
  if (input.workspaceSlug !== undefined && input.workspaceSlug !== ctx.workspaceSlug) {
    return { error: "invalid_input" } as const;
  }
  const bound: Record<string, unknown> = policy.workspaceDiscovery
    ? { ...input }
    : { ...input, workspaceSlug: ctx.workspaceSlug };
  if (
    source !== "observe" &&
    generatedId &&
    (source === "model" ||
      (source === "retry" && generatedId.retry === "mint") ||
      bound[generatedId.key] === undefined)
  ) {
    bound[generatedId.key] = crypto.randomUUID();
  }
  const parsed = tool.inputSchema.safeParse(bound);
  if (!parsed.success) {
    return { error: "invalid_input" } as const;
  }
  return { bound, parsed: parsed.data };
};

const observe = async <Name extends WorkspaceToolName>(
  ctx: AssistantContext,
  tool: ActorTool<Name>,
  policy: AssistantPolicy<Name>,
  { parsed, bound }: { parsed: ToolInput<Name>; bound: Record<string, unknown> },
) => {
  const { access } = policy;
  const result = await tool.executeParsed(parsed);
  if (result.status !== "ok") {
    const observation: AssistantReceipt = {
      result,
      dependencies: [{ kind: access }],
      citations: [],
    };
    return { result, observation };
  }
  const observation = await describeSuccess({
    name: tool.name,
    access,
    input: parsed,
    success: result,
    workspaceSlug: ctx.workspaceSlug,
    project: policy.project,
    sourceInput: bound,
  });
  return { result, observation };
};

const prepare = async <Name extends WorkspaceToolName>(
  ctx: AssistantContext,
  tool: ActorTool<Name>,
  policy: AssistantPolicy<Name>,
  input: Record<string, unknown>,
  source: AssistantPreviewSource,
) => {
  if (!policy.preview) {
    return { observation: receipt("invalid_input") };
  }
  const resolved = await resolveInput(ctx, tool, policy, input, source);
  if (resolved.error) {
    return { observation: receipt(resolved.error) };
  }
  const observation = await prepareWrite({
    context: ctx,
    name: tool.name,
    access: policy.access,
    steps: policy.preview,
    input: resolved.bound,
    parsed: resolved.parsed,
    refresh: source !== "model",
  });
  return { resolved, observation };
};

const simulatedInvitation = (dependencies: AssistantDependency[]): AssistantExecution => ({
  kind: "completed",
  dependencies,
  citations: [],
  result: {
    status: "ok",
    delivery: "simulated",
    message:
      "The user approved the invitation preview. Merit simulated delivery without sending an email.",
  },
});

// Bind argument validation, execution and projection while the tool's input and result are known.
// The conversation dispatches uniform methods on the resulting registration by name.
export const register = <Name extends WorkspaceToolName>(
  ctx: AssistantContext,
  tool: ActorTool<Name>,
  policy: AssistantPolicy<Name>,
) => {
  const { name } = tool;

  const execute = async (
    approved: AssistantPreview,
    propose: AssistantCatalog["preview"],
  ): Promise<AssistantExecution> => {
    if (!policy.preview) {
      return executionReceipt(receipt("invalid_input"));
    }
    const { resolved, observation: current } = await prepare(
      ctx,
      tool,
      policy,
      approved.input,
      "refresh",
    );
    if (!resolved || !("preview" in current) || !current.preview) {
      return executionReceipt(current, approved);
    }
    if (canonicalJson(approved) !== canonicalJson(current.preview)) {
      return {
        ...receipt("stale"),
        kind: "stale",
        dependencies: current.dependencies,
        retry: current.preview,
      };
    }
    if (current.preview.deliveryMode === "simulated") {
      return simulatedInvitation(current.dependencies);
    }
    const { result, observation } = await observe(ctx, tool, policy, resolved);
    observation.dependencies.push(...current.dependencies);
    if (result.status === "ok") {
      // A replay can report the previous email failure while returning its original message ticket.
      if (result.reviewerDelivery) {
        return { ...observation, kind: "delivering", delivery: result.reviewerDelivery };
      }
      if (policy.onSuccess) {
        return policy.onSuccess(resolved.parsed, result, observation, propose);
      }
    }
    return executionReceipt(observation, approved);
  };

  const read = async (input: Record<string, unknown>) => {
    if (policy.preview) {
      return receipt("invalid_input");
    }
    const resolved = await resolveInput(ctx, tool, policy, input, "model");
    if (resolved.error) {
      return receipt(resolved.error);
    }
    return (await observe(ctx, tool, policy, resolved)).observation;
  };

  const resolveReviewOutcome = async (
    approved: AssistantPreview,
    operation: ReviewRunOperation<Name> | undefined,
  ) => {
    if (!operation) {
      return undefined;
    }
    const resolved = await resolveInput(ctx, tool, policy, approved.input, "observe");
    return resolved.error ? undefined : operation(ctx, resolved.parsed, approved);
  };

  return {
    name,
    definition: () => providerDefinition(tool, policy),
    preview: async (input: Record<string, unknown>, source: AssistantPreviewSource) =>
      (await prepare(ctx, tool, policy, input, source)).observation,
    execute,
    read,
    readReviewOutcome: (approved: AssistantPreview) =>
      resolveReviewOutcome(approved, policy.reviewRun?.read),
    cancelReviewOutcome: (approved: AssistantPreview) =>
      resolveReviewOutcome(approved, policy.reviewRun?.cancel),
  };
};
