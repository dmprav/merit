import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import type { Conversation } from "@merit/assistant/conversation";
import type { ApplicationShell } from "@merit/ui/application-shell";

import { grantWorkQueryKey } from "../../shared/grant-work-query-key";
import { useShortcut } from "../navigation/search-shortcut";
import { meritAiSettingsOptions, setMeritAiConsent } from "../workspace/data/merit-ai-settings";
import { MeritAiConsentDialog } from "../workspace/merit-ai-consent";
import { AssistantRequestError, type PanelWidthStorage } from "./contracts";
import { useMeritAiChat, type MeritAiChat } from "./controllers/use-merit-ai-chat";
import { useMeritAiPanel } from "./controllers/use-merit-ai-panel";
import { conversationClient } from "./data/conversations";
import { panelWidthStorage } from "./data/panel-width";
import {
  ChatNavigation,
  MeritAiComposer,
  MeritAiConversation,
} from "./views/merit-ai-conversation";

type Companion = NonNullable<ComponentProps<typeof ApplicationShell>["companion"]>;

type Setup = {
  connect?: typeof conversationClient;
  isInitiallyOpen?: boolean;
  widthStorage?: PanelWidthStorage;
};

export const MeritAiSetup = createContext<Setup>({});
const MeritAiContext = createContext<{ companion: Companion; open: () => void } | undefined>(
  undefined,
);

export const useMeritAiShell = () => useContext(MeritAiContext);

const useFirstUse = (
  workspaceSlug: string,
  isDemo: boolean,
  { busy, send }: Pick<MeritAiChat, "busy" | "send">,
  attachedPage: string | undefined,
) => {
  const queries = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<{ finish: (enabled: boolean) => void } | null>(null);
  const [checking, setChecking] = useState(false);
  const [consentError, setConsentError] = useState(false);
  const checkingRef = useRef(false);

  const authorize = async () => {
    const settings = await queries.fetchQuery({
      ...meritAiSettingsOptions(workspaceSlug),
      staleTime: 0,
    });
    if (!settings.configured) {
      throw new AssistantRequestError("provider_unconfigured");
    }
    if (settings.enabled) {
      return true;
    }
    if (!isDemo) {
      throw new AssistantRequestError("consent_required");
    }
    setConsentError(false);
    return new Promise<boolean>((finish) => setPending({ finish }));
  };

  const ask = async (message: string) => {
    if (busy) {
      return;
    }
    const trigger = document.activeElement;
    await send(message, attachedPage, authorize);
    if (
      document.activeElement === trigger ||
      (document.activeElement === document.body && !trigger?.isConnected)
    ) {
      box.current?.querySelector("textarea")?.focus();
    }
  };

  const accept = async () => {
    if (!pending || checkingRef.current) {
      return;
    }
    checkingRef.current = true;
    setChecking(true);
    try {
      await setMeritAiConsent(queries, workspaceSlug, true);
      setPending(null);
      pending.finish(true);
    } catch {
      setConsentError(true);
    }
    checkingRef.current = false;
    setChecking(false);
  };

  const cancel = () => {
    if (!checkingRef.current) {
      pending?.finish(false);
      setPending(null);
    }
  };

  return { box, pending, cancel, checking, consentError, ask, accept };
};

/** Refresh ordinary workspace screens when a committed assistant action becomes visible,
 * including work that completed while its owner had the panel closed. */
const useRefreshGrantWork = (workspaceSlug: string, snapshot: Conversation | null) => {
  const queries = useQueryClient();
  const [observed] = useState(() => new Set<string>());
  useEffect(() => {
    if (!snapshot) {
      return;
    }
    let changed = false;
    for (const group of snapshot.groups) {
      for (const action of group.actions) {
        const id = `${snapshot.id}:${action.id}`;
        if (action.status === "succeeded" && !observed.has(id)) {
          observed.add(id);
          changed = true;
        }
      }
    }
    if (changed) {
      void queries.invalidateQueries({ queryKey: grantWorkQueryKey(workspaceSlug) });
    }
  }, [queries, workspaceSlug, snapshot, observed]);
};

export const MeritAi = ({
  workspaceSlug,
  isDemo,
  children,
}: {
  workspaceSlug: string;
  isDemo: boolean;
  children: ReactNode;
}) => {
  const { t } = useTranslation("meritAi");
  const setup = useContext(MeritAiSetup);
  const [client] = useState(() => (setup.connect ?? conversationClient)(workspaceSlug));
  const panel = useMeritAiPanel({
    isInitiallyOpen: setup.isInitiallyOpen ?? false,
    widthStorage: setup.widthStorage ?? panelWidthStorage,
  });
  const chat = useMeritAiChat(client, panel.isOpen);
  const recentChats = useRef<HTMLButtonElement>(null);
  useRefreshGrantWork(workspaceSlug, chat.snapshot);
  useShortcut("j", panel.toggle);
  const { box, pending, cancel, checking, consentError, ask, accept } = useFirstUse(
    workspaceSlug,
    isDemo,
    { busy: chat.busy, send: chat.send },
    panel.attachedPage,
  );
  const companion: Companion = {
    label: t("title"),
    isOpen: panel.isOpen,
    onClose: panel.close,
    closeLabel: t("close"),
    resizeLabel: t("resize"),
    width: panel.width,
    onWidthChange: panel.saveWidth,
    headerActions: (
      <ChatNavigation
        disabled={chat.busy || checking}
        fresh={chat.fresh}
        showHistory={chat.showHistory}
        recentChats={recentChats}
      />
    ),
    children: (
      <MeritAiConversation
        chat={chat}
        isDemo={isDemo}
        checking={checking}
        recentChats={recentChats}
        attached={panel.applicationAttached}
        onAsk={(question) => void ask(question)}
      />
    ),
    footer: (
      <MeritAiComposer
        historyOpen={chat.history !== null}
        draft={chat.draft}
        setDraft={chat.setDraft}
        status={chat.snapshot?.status}
        busy={chat.busy || checking}
        onStop={() => void chat.change({ action: "stop" })}
        boxRef={box}
        onSend={(question) => void ask(question)}
        chip={panel.chipTitle ? { title: panel.chipTitle, onRemove: panel.detach } : undefined}
      />
    ),
  };
  return (
    <MeritAiContext value={{ open: panel.open, companion }}>
      {children}
      <MeritAiConsentDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) {
            cancel();
          }
        }}
        onAccept={() => void accept()}
        pending={checking}
        error={consentError}
      />
    </MeritAiContext>
  );
};
