import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { assistantMessageSchema } from "@merit/assistant/wire";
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
  chat,
  chip,
  onSend,
  boxRef,
  checking,
}: {
  chat: MeritAiChat;
  chip: { title: string; onRemove: () => void } | undefined;
  onSend: (text: string) => void;
  boxRef: RefObject<HTMLDivElement | null>;
  checking: boolean;
}) => {
  const { t } = useTranslation("meritAi");
  if (chat.history) {
    return null;
  }
  return (
    <div ref={boxRef}>
      <MessageBox
        label={t("message.label")}
        isLabelHidden
        description={t("message.description")}
        value={chat.draft}
        onChange={chat.setDraft}
        sendLabel={t("message.send")}
        onSend={onSend}
        isBusy={chat.snapshot?.status === "running"}
        isSendDisabled={
          chat.busy ||
          checking ||
          Boolean(chat.snapshot && unfinished(chat.snapshot.status)) ||
          !assistantMessageSchema.safeParse(chat.draft).success
        }
        placeholder={t("message.placeholder")}
        stopLabel={t("message.stop")}
        onStop={() => void chat.change({ action: "stop" })}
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

const ErrorNotice = ({ chat }: { chat: MeritAiChat }) => {
  const { t } = useTranslation("meritAi");
  const { error } = chat;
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
        <Button variant="quiet" isDisabled={chat.busy} onPress={chat.recover}>
          {t("reopen")}
        </Button>
      }
    >
      {message} {error.retryAt && t("retryAt", { time: new Date(error.retryAt).toLocaleString() })}
    </Notice>
  );
};

const Messages = ({
  chat,
  disabled,
  prefix,
  onCitation,
}: {
  chat: MeritAiChat;
  disabled: boolean;
  prefix: string;
  onCitation: (key: string, id: string) => void;
}) => {
  const { t } = useTranslation("meritAi");
  const { snapshot } = chat;
  return (
    <Conversation
      label={t("conversation")}
      followKey={
        (snapshot &&
          String(snapshot.messages.findLastIndex((message) => message.role === "user"))) ||
        undefined
      }
    >
      {snapshot?.messages.map((message, index) => (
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

const ConversationWork = ({ chat }: { chat: MeritAiChat }) => {
  const { t } = useTranslation("meritAi");
  const { snapshot } = chat;
  const working = snapshot?.status === "running";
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
        <Proposal key={group.id} group={group} chat={chat} />
      ))}
      {snapshot?.status === "awaiting_approval" && (
        <Button
          variant="quiet"
          isDisabled={chat.busy}
          onPress={() => void chat.change({ action: "stop" })}
        >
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
          {snapshot.retryAt && t("retryAt", { time: new Date(snapshot.retryAt).toLocaleString() })}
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
  chat,
  checking,
  recentChats,
}: {
  chat: MeritAiChat;
  checking: boolean;
  recentChats: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useTranslation("meritAi");
  const disabled = chat.busy || checking;
  return (
    <Inline gap={2}>
      <Button variant="quiet" isDisabled={disabled} onPress={chat.fresh}>
        {t("fresh")}
      </Button>
      <Button
        ref={recentChats}
        variant="quiet"
        isDisabled={disabled}
        onPress={() => void chat.showHistory()}
      >
        {t("recent")}
      </Button>
    </Inline>
  );
};

const useEvidenceFocus = ({ evidence, cite, clearEvidence }: MeritAiChat) => {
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
  const { prefix, back, openEvidence, returnToCitation } = useEvidenceFocus(chat);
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
      <ErrorNotice chat={chat} />
      {history ? (
        <ChatHistory
          chat={chat}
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
          <Messages chat={chat} disabled={disabled} prefix={prefix} onCitation={openEvidence} />
          {!snapshot?.messages.length && !chat.error && (
            <Suggestions attached={attached} onAsk={onAsk} disabled={disabled} />
          )}
          <ConversationWork chat={chat} />
          <StatusMessage
            message={chat.announcement?.text ?? null}
            eventId={chat.announcement?.id ?? ""}
          />
        </>
      )}
    </div>
  );
};
