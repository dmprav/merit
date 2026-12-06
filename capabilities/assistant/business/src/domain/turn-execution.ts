import type { ProviderAdmissionRefusal } from "@merit/organizations/domain";
import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";

import type {
  AssistantCheckpoint,
  CheckpointIntent,
  CheckpointView,
  StoredConversation,
} from "./checkpoint";
import type { readObservation } from "./observation";
import type { AssistantCatalog, DeliveryTicket } from "./tools";

export type AssistantRuntimeCatalog = AssistantCatalog & {
  readObservation?: (input: Record<string, unknown>) => Promise<ReturnType<typeof readObservation>>;
  /**
   * Put the failed message of a saved ticket back to `pending`, in the retry's own transaction,
   * so its workflow sends it again. Returns whether the message went back to pending.
   */
  retryDelivery: (ticket: DeliveryTicket) => Promise<boolean>;
  /** Where the saved message stands now. `pending` means a later step asks again. */
  deliver: (ticket: DeliveryTicket) => Promise<"sent" | "failed" | "unavailable" | "pending">;
};

/** These operations share the current conversation write and its locks. */
export type LockedTurn = {
  catalog: AssistantRuntimeCatalog;
  prepareAttempt: (attemptId: string) => Promise<ProviderAttempt | undefined>;
  admission: {
    busy: () => Promise<boolean>;
    refusal: () => Promise<ProviderAdmissionRefusal | null>;
    admit: () => Promise<
      { ok: true; id: string } | { ok: false; reason: ProviderAdmissionRefusal }
    >;
  };
};

export type LockedTurnOperation = (
  current: StoredConversation,
  turn: LockedTurn,
) => Promise<AssistantCheckpoint | null> | AssistantCheckpoint | null;

export type LockedTurnUpdate = {
  revision: number | "latest";
  update: LockedTurnOperation;
  intent: CheckpointIntent;
  view: CheckpointView;
};
