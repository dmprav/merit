import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import type { Conversation as ChatSnapshot } from "@merit/assistant/conversation";
import { assistantMessageSchema } from "@merit/assistant/wire";
import { useFormat } from "@merit/i18n/format";
import { Button } from "@merit/ui/button";
import { Conversation, ConversationMessage } from "@merit/ui/conversation";
import { Inline, Stack } from "@merit/ui/layout";
import { MessageBox } from "@merit/ui/message-box";
import { Notice } from "@merit/ui/notice";
import { StatusMessage } from "@merit/ui/status-message";
import { Text } from "@merit/ui/text";

import { unfinished } from "../contracts";
import type { MeritAiChat } from "../controllers/use-merit-ai-chat";
import { ChatHistory } from "./chat-history";
import styles from "./merit-ai.module.css";
import { Proposal } from "./proposal";
import { RecordValue, readableName } from "./record-fields";

export const MeritAiComposer = ({
  historyOpen,
  draft,
  setDraft,
  status,
  busy,
  chip,
  onSend,
  onStop,
  boxRef,
}: Pick<MeritAiChat, "draft" | "setDraft" | "busy"> & {
  historyOpen: boolean;
  status: ChatSnapshot["status"] | undefined;
  chip: { title: string; onRemove: () => void } | undefined;
  onSend: (text: string) => void;
  boxRef: RefObject<HTMLDivElement | null>;
  onStop: () => void;
}) => {
  const { t } = useTranslation("meritAi");
  if (historyOpen) {
    return null;
  }
  return (
    <div ref={boxRef}>
      <MessageBox
        label={t("message.label")}
        isLabelHidden
        description={t("message.description")}
        value={draft}
        onChange={setDraft}
        sendLabel={t("message.send")}
        onSend={onSend}
        isBusy={status === "running"}
        isSendDisabled={
          busy ||
          Boolean(status && unfinished(status)) ||
          !assistantMessageSchema.safeParse(draft).success
        }
        placeholder={t("message.placeholder")}
        stopLabel={t("message.stop")}
        onStop={onStop}
        chips={
          chip && [
            {
              id: "page",
              label: chip.title,
              removeLabel: t("message.removeContext", { title: chip.title }),
              onRemove: chip.onRemove,
            },
          ]
        }
        autoFocus
      />
    </div>
  );
};

const ErrorNotice = ({ error, busy, recover }: Pick<MeritAiChat, "error" | "busy" | "recover">) => {
  const { t } = useTranslation("meritAi");
  const { timestamp } = useFormat();
  if (!error) {
    return null;
  }
  let message: string = t("unavailable");
  switch (error.status) {
    case "not_found":
    case "forbidden":
    case "signed_out":
      message = t("forbidden");
      break;
    case "consent_required":
      message = t("disabled");
      break;
    case "provider_unconfigured":
      message = t("unconfigured");
      break;
    case "rate_limited":
      message = t(error.reason === "conversation" ? "concurrent" : "limited");
      break;
    case "conflict":
      message = t("conflict");
      break;
  }
  return (
    <Notice
      tone="danger"
      appearance="inline"
      role="alert"
      actions={
        <Button variant="quiet" isDisabled={busy} onPress={recover}>
          {t("reopen")}
        </Button>
      }
    >
      {message} {error.retryAt && t("retryAt", { time: timestamp(error.retryAt) })}
    </Notice>
  );
};

const Messages = ({
  messages,
  disabled,
  prefix,
  onCitation,
}: {
  messages: ChatSnapshot["messages"] | undefined;
  disabled: boolean;
  prefix: string;
  onCitation: (key: string, id: string) => void;
}) => {
  const { t } = useTranslation("meritAi");
  return (
    <Conversation
      label={t("conversation")}
      followKey={messages && String(messages.findLastIndex((message) => message.role === "user"))}
    >
      {messages?.map((message, index) => (
        <ConversationMessage
          key={index}
          author={message.role === "user" ? "person" : "assistant"}
          authorLabel={t(message.role === "user" ? "authors.person" : "authors.assistant")}
        >
          {message.text.split(/\n\s*\n/).map((text, paragraph) => (
            <p key={paragraph}>{text}</p>
          ))}
          {message.role === "assistant" &&
            message.citations.map((source) => (
              <Button
                key={source.key}
                id={`${prefix}-${index}-${source.key}`}
                variant="quiet"
                isDisabled={disabled}
                onPress={(event) => onCitation(source.key, event.target.id)}
              >
                {source.key} · {source.label}
              </Button>
            ))}
        </ConversationMessage>
      ))}
    </Conversation>
  );
};

const ConversationWork = ({
  snapshot,
  busy,
  change,
}: Pick<MeritAiChat, "snapshot" | "busy" | "change">) => {
  const { t } = useTranslation("meritAi");
  const { timestamp } = useFormat();
  const working = snapshot?.status === "running";
  const awaitingApproval = snapshot?.status === "awaiting_approval";
  const failed = snapshot?.status === "failed";
  return (
    <>
      {" "}
      {Boolean(snapshot?.progress.length) && (
        <details>
          <summary>{t("progress")}</summary>
          <ul>
            {snapshot?.progress.map((step, i) => (
              <li key={i}>{readableName(step.name)}</li>
            ))}
          </ul>
        </details>
      )}
      {snapshot?.groups.map((group) => (
        <Proposal
          key={group.id}
          group={group}
          busy={busy}
          change={change}
          awaitingApproval={awaitingApproval}
        />
      ))}
      {awaitingApproval && (
        <Button variant="quiet" isDisabled={busy} onPress={() => void change({ action: "stop" })}>
          {t("message.stop")}
        </Button>
      )}
      {working && <Text variant="supporting">{t("working")}</Text>}
      {snapshot?.status === "stopped" && (
        <Notice appearance="inline" tone="neutral">
          {t("stopped")}
        </Notice>
      )}
      {failed && (
        <Notice appearance="inline" tone="danger" role="alert">
          {snapshot.error || t("failed")}{" "}
          {snapshot.retryAt && t("retryAt", { time: timestamp(snapshot.retryAt) })}
        </Notice>
      )}
    </>
  );
};

const Suggestions = ({
  attached,
  onAsk,
  disabled,
}: {
  attached: boolean;
  onAsk: (text: string) => void;
  disabled: boolean;
}) => {
  const { t } = useTranslation("meritAi");
  return (
    <>
      <div className={styles.greeting}>
        <Text variant="supporting">{t("empty")}</Text>
      </div>
      <ul className={styles.suggestions} aria-label={t("suggestions.label")}>
        {(attached ? (["changes", "reviews"] as const) : (["reviews"] as const)).map((kind) => (
          <li key={kind}>
            <Button
              variant="quiet"
              alignment="fill"
              isDisabled={disabled}
              onPress={() => onAsk(t(`suggestions.${kind}`))}
            >
              {t(`suggestions.${kind}`)}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
};

export const ChatNavigation = ({
  disabled,
  fresh,
  showHistory,
  recentChats,
}: Pick<MeritAiChat, "fresh" | "showHistory"> & {
  disabled: boolean;
  recentChats: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useTranslation("meritAi");
  return (
    <Inline gap={2}>
      <Button variant="quiet" isDisabled={disabled} onPress={fresh}>
        {t("fresh")}
      </Button>
      <Button
        ref={recentChats}
        variant="quiet"
        isDisabled={disabled}
        onPress={() => void showHistory()}
      >
        {t("recent")}
      </Button>
    </Inline>
  );
};

const useEvidenceFocus = ({
  evidence,
  cite,
  clearEvidence,
}: Pick<MeritAiChat, "evidence" | "cite" | "clearEvidence">) => {
  const prefix = useId();
  const back = useRef<HTMLButtonElement>(null);
  const citation = useRef<string | null>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (document.activeElement === document.body) {
      if (evidence) {
        back.current?.focus();
      } else if (returning.current && citation.current) {
        document.getElementById(citation.current)?.focus();
      }
    }
    returning.current = false;
  }, [evidence]);

  const openEvidence = (key: string, id: string) => {
    citation.current = id;
    void cite(key);
  };

  const returnToCitation = () => {
    returning.current = true;
    clearEvidence();
  };

  return { prefix, back, openEvidence, returnToCitation };
};

export const MeritAiConversation = ({
  chat,
  attached,
  onAsk,
  checking,
  recentChats,
}: {
  chat: MeritAiChat;
  attached: boolean;
  onAsk: (text: string) => void;
  checking: boolean;
  recentChats: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useTranslation("meritAi");
  const { snapshot, history, evidence } = chat;
  const { prefix, back, openEvidence, returnToCitation } = useEvidenceFocus({
    evidence,
    cite: chat.cite,
    clearEvidence: chat.clearEvidence,
  });
  const disabled = chat.busy || checking;
  const firstHistoryAction = useRef<HTMLButtonElement>(null);
  const openedHistory = useRef<typeof history>(null);
  useLayoutEffect(() => {
    // The list can render before its buttons are enabled.
    if (disabled || history === openedHistory.current) {
      return;
    }
    openedHistory.current = history;
    const active = document.activeElement;
    if (history && (active === document.body || active === recentChats.current)) {
      firstHistoryAction.current?.focus();
    }
  }, [disabled, history, recentChats]);
  return (
    <div className={styles.thread} data-empty={!snapshot?.messages.length || undefined}>
      <ErrorNotice error={chat.error} busy={chat.busy} recover={chat.recover} />
      {history ? (
        <ChatHistory
          select={chat.select}
          closeHistory={chat.closeHistory}
          history={history}
          disabled={disabled}
          firstHistoryAction={firstHistoryAction}
        />
      ) : evidence ? (
        <Stack gap={2}>
          <Text as="strong" variant="emphasis">
            {evidence.citation.label}
          </Text>
          <Text variant="supporting">
            {evidence.citation.key} · {t("version", { version: evidence.citation.version })}
          </Text>
          {evidence.observations.map((observation, index) => (
            <details key={index} open={index === 0}>
              <summary>{readableName(observation.name)}</summary>
              <RecordValue value={observation.result} />
            </details>
          ))}
          <Button ref={back} variant="secondary" onPress={returnToCitation}>
            {t("back")}
          </Button>
        </Stack>
      ) : (
        <>
          <Messages
            messages={snapshot?.messages}
            disabled={disabled}
            prefix={prefix}
            onCitation={openEvidence}
          />
          {!snapshot?.messages.length && !chat.error && (
            <Suggestions attached={attached} onAsk={onAsk} disabled={disabled} />
          )}
          <ConversationWork snapshot={snapshot} busy={chat.busy} change={chat.change} />
          <StatusMessage
            message={chat.announcement?.text ?? null}
            eventId={chat.announcement?.id ?? ""}
          />
        </>
      )}
    </div>
  );
};
