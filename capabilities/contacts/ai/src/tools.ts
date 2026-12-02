import { z } from "zod";

import { defineActorTool } from "@merit/ai";
import { cursorPage } from "@merit/ai/contracts";
import type { Actor } from "@merit/auth";
import {
  contactCommandSchema,
  contactCommands,
  contactListInput,
  contactReadInput,
} from "@merit/contacts/api";

import type { ContactOperations } from "./operations";
import { contactSchema, contactReadErrorSchema, contactWriteErrorSchema } from "./responses";

const resultSchema = z.object({ status: z.literal("ok"), contact: contactSchema });

export const createContactTools = (actor: Actor, contacts: ContactOperations) => [
  defineActorTool(
    actor,
    "list_contacts",
    {
      errorSchema: contactReadErrorSchema,
      description:
        "List bounded shared contact summaries in stable contactId order. Pass nextPage to this tool. Filter archived explicitly or omit the filter for all contacts.",
      inputSchema: contactListInput,
      outputSchema: z.object({
        status: z.literal("ok"),
        contacts: z.array(contactSchema),
        nextPage: contactListInput.required({ after: true }).nullable(),
      }),
    },
    async (input) => {
      const result = await contacts.listContactSummaries(actor, input);
      return result.status === "ok" ? cursorPage(input, result) : result;
    },
  ),
  defineActorTool(
    actor,
    "get_contact",
    {
      errorSchema: contactReadErrorSchema,
      description:
        "Read current shared contact details and contactRevision before editing or changing archive status.",
      inputSchema: contactReadInput,
      outputSchema: resultSchema,
    },
    (input) => contacts.getContact(actor, input),
  ),
  ...createContactWrites(actor, contacts),
];

const createContactWrites = (actor: Actor, contacts: ContactOperations) => {
  const tool = <Name extends string, Shape extends z.ZodRawShape>(
    name: Name,
    description: string,
    command: { shape: Shape & { action: z.ZodLiteral<string> } },
  ) => {
    const { action, ...fieldsSchema } = command.shape;
    return defineActorTool(
      actor,
      name,
      {
        description,
        inputSchema: z.strictObject(fieldsSchema),
        outputSchema: resultSchema,
        errorSchema: contactWriteErrorSchema,
      },
      async (input) => {
        const result = await contacts.changeContact(
          actor,
          contactCommandSchema.parse({ ...input, action: action.value }),
        );
        if (result.status === "ok") {
          const { id, revision, name, email, affiliation, archived } = result.contact;
          return {
            status: "ok" as const,
            contact: {
              contactId: id,
              contactRevision: revision,
              name,
              email,
              affiliation,
              archived,
            },
          };
        }
        return result.status === "invalid" && result.error === "outstanding_requests"
          ? {
              ...result,
              outstanding: result.outstanding.map(({ publicId, title }) => ({
                applicationId: publicId,
                title,
              })),
            }
          : result;
      },
    );
  };

  return [
    tool(
      "create_contact",
      "Create a shared contact. Supply a new contactId UUID and reuse it on retry.",
      contactCommands.create,
    ),
    tool(
      "update_contact",
      "Update a shared contact. Include only the fields to change; omitted fields keep their saved values.",
      contactCommands.update,
    ),
    tool(
      "archive_contact",
      "Archive a contact using expectedContactRevision. Outstanding review requests prevent archiving. Preserves current contact details.",
      contactCommands.archive,
    ),
    tool(
      "restore_contact",
      "Restore an archived contact using expectedContactRevision, preserving its current details.",
      contactCommands.restore,
    ),
  ];
};

export type { ContactOperations } from "./operations";
