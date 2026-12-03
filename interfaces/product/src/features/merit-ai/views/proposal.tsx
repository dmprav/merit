import { useLayoutEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Conversation } from "@merit/assistant/conversation";
import { Button } from "@merit/ui/button";
import { Inline, Stack } from "@merit/ui/layout";
import { Panel } from "@merit/ui/panel";
import { Text } from "@merit/ui/text";

import type { MeritAiChat } from "../controllers/use-merit-ai-chat";
import { readableName, RecordValue } from "./record-fields";

type Action = Conversation["groups"][number]["actions"][number];

const PreviewDetails = ({
  preview,
  result,
  ready,
  isDemo,
}: Pick<Action, "preview" | "result"> & { ready: boolean; isDemo: boolean }) => {
  const { t } = useTranslation("meritAi");
  return (
    <>
      {" "}
      {preview.targets.map((target, index) => (
        <p key={index}>
          {target.label} · {t("version", { version: target.version })}
        </p>
      ))}
      <details open={ready}>
        <summary>{t("proposal.input")}</summary>
        <RecordValue value={preview.input} />
        {preview.changes && (
          <>
            <strong>{t("proposal.changes")}</strong>
            <RecordValue value={preview.changes} />
          </>
        )}
        {preview.effects.map((effect, index) => (
          <p key={index}>{effect}</p>
        ))}
        {isDemo && preview.effects.some((effect) => /email|mail|invitation/i.test(effect)) && (
          <p>{t("proposal.demoNotice")}</p>
        )}
      </details>
      {result && (
        <details>
          <summary>{t("proposal.result")}</summary>
          <RecordValue value={result} />
        </details>
      )}
    </>
  );
};

const useOutcomeFocus = (ready: boolean) => {
  const statusRef = useRef<HTMLElement>(null);
  const choiceRef = useRef(false);
  useLayoutEffect(() => {
    if (!ready && choiceRef.current && document.activeElement === document.body) {
      statusRef.current?.focus();
    }
    choiceRef.current = false;
  }, [ready]);

  const focusOutcome = () => {
    choiceRef.current = true;
  };

  return { statusRef, focusOutcome };
};

export const Proposal = ({
  group,
  chat,
  isDemo,
}: {
  group: Conversation["groups"][number];
  chat: MeritAiChat;
  isDemo: boolean;
}) => {
  const { t } = useTranslation("meritAi");
  const [excluded, setExcluded] = useState<string[]>([]);
  const waiting = group.actions.filter((action) => action.status === "waiting");
  const selected = waiting.map((action) => action.id).filter((id) => !excluded.includes(id));
  const ready = waiting.length > 0 && chat.snapshot?.status === "awaiting_approval";
  const prefix = useId();
  const { statusRef, focusOutcome } = useOutcomeFocus(ready);
  return (
    <Panel
      as="section"
      ref={statusRef}
      tabIndex={-1}
      aria-describedby={group.actions.map(({ id }) => `${prefix}-${id}`).join(" ")}
      aria-label={readableName(group.actions[0]?.preview.name ?? "")}
    >
      <Stack gap={3}>
        {group.actions.map(({ id, preview, status, result, canRetry }) => (
          <Stack gap={2} key={id}>
            <Text as="strong" variant="emphasis">
              {readableName(preview.name)}
            </Text>
            <div id={`${prefix}-${id}`}>{t(`proposal.${status}`)}</div>
            <PreviewDetails preview={preview} result={result} ready={ready} isDemo={isDemo} />
            {ready && status === "waiting" && waiting.length > 1 && (
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  disabled={chat.busy}
                  onChange={(event) =>
                    setExcluded(
                      event.target.checked
                        ? excluded.filter((item) => item !== id)
                        : [...excluded, id],
                    )
                  }
                />
                {preview.targets.map((target) => target.label).join(", ") ||
                  readableName(preview.name)}
              </label>
            )}
            {canRetry && (
              <Button
                variant="secondary"
                isDisabled={chat.busy}
                onPress={() =>
                  void chat.change({ action: "retry", previewId: group.id, actionId: id })
                }
              >
                {t("proposal.retry")}
              </Button>
            )}
          </Stack>
        ))}
        {ready && (
          <Inline gap={2} justify="end">
            <Button
              variant="secondary"
              aria-disabled={chat.busy}
              onPress={() => {
                focusOutcome();
                void chat.change({ action: "decline", previewId: group.id });
              }}
            >
              {t("proposal.decline")}
            </Button>
            <Button
              variant="primary"
              aria-disabled={chat.busy || !selected.length}
              onPress={() => {
                if (!selected.length) {
                  return;
                }
                focusOutcome();
                void chat.change({ action: "approve", previewId: group.id, actionIds: selected });
              }}
            >
              {t("proposal.approve")}
            </Button>
          </Inline>
        )}
      </Stack>
    </Panel>
  );
};
