import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";

import { Brand } from "../../components/brand/brand";
import { Icon } from "../../components/icon/icon";
import { matchesMedia } from "../../foundations/viewport";
import { Conversation, ConversationMessage } from "../conversation/conversation";
import { MessageBox } from "../message-box/message-box";
import { PageHeader } from "../page-header/page-header";
import { StateMessage } from "../state-message/state-message";
import { showToast } from "../toast/toast";
import {
  ApplicationRecovery,
  ApplicationAccount,
  ApplicationContext,
  ApplicationContextOption,
  ApplicationNavigationButton,
  ApplicationPage,
  ApplicationShell,
  useCloseNavigation,
} from "./application-shell";
import styles from "./application-sidebar.module.css";

/** The thread scrolls in the panel's body; the message box stays below it in the footer. */
const AssistantThread = ({ count }: { count: number }) => (
  <Conversation label="Conversation">
    {Array.from({ length: count }, (_, index) => [
      <ConversationMessage key={`question-${index}`} author="person" authorLabel="You">
        <p>Earlier question {index + 1}</p>
      </ConversationMessage>,
      <ConversationMessage key={`answer-${index}`} author="assistant" authorLabel="Assistant">
        <p>The answer to earlier question {index + 1}.</p>
      </ConversationMessage>,
    ])}
    <ConversationMessage author="person" authorLabel="You">
      <p>Which applications in this round still need a second review?</p>
    </ConversationMessage>
    <ConversationMessage author="assistant" authorLabel="Assistant">
      <p>
        Three applications have one review so far: Riverside Youth Arts, Harbour Learning Garden,
        and Northside Repair Cafe.
      </p>
    </ConversationMessage>
  </Conversation>
);

const AssistantMessageBox = ({
  draft,
  onDraftChange,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
}) => (
  <MessageBox
    label="Message"
    isLabelHidden
    placeholder="Ask about this round"
    value={draft}
    onChange={onDraftChange}
    sendLabel="Send message"
    onSend={() => onDraftChange("")}
    stopLabel="Stop"
    onStop={() => {}}
    autoFocus
  />
);

/** Closes the compact navigation drawer before opening the panel over the page. */
const AssistantOpener = ({ onOpen }: { onOpen: () => void }) => {
  const closeNavigation = useCloseNavigation();

  return (
    <ApplicationNavigationButton
      icon="assistant"
      label="Open assistant"
      onPress={() => {
        closeNavigation();
        onOpen();
      }}
    />
  );
};

type ShellExampleProps = {
  name: string;
  loading: boolean;
  signedIn: boolean;
  /** Shows the companion panel, opened or closed, with its opener in the navigation. */
  companion?: { open: boolean; width?: number; earlierMessages?: number };
};

const onCompanionWidthChange = fn();

const ShellExample = ({ name, loading, signedIn, companion }: ShellExampleProps) => {
  const [open, setOpen] = useState(companion?.open ?? false);
  const [draft, setDraft] = useState("");

  return (
    <ApplicationShell
      brand={
        <a href="#main">
          <Brand />
        </a>
      }
      contextLabel={name}
      navigationLabel="Main navigation"
      skipLabel="Skip to content"
      openNavigationLabel="Open navigation"
      closeNavigationLabel="Close navigation"
      identity={
        <ApplicationContext name={name} label="Switch workspace">
          <a href="#main" aria-current="true">
            <ApplicationContextOption name={name} />
          </a>
          <a href="#main">
            <ApplicationContextOption name="Birch Foundation" />
          </a>
        </ApplicationContext>
      }
      navigation={
        <>
          <a href="#main" aria-current="page">
            <Icon name="layers" />
            Funding rounds
          </a>
          <a href="#main" className={styles.navigationGroupStart}>
            <Icon name="addressBook" />
            Contacts
          </a>
          <a href="#main">
            <Icon name="people" />
            Team
          </a>
          {companion && <AssistantOpener onOpen={() => setOpen(true)} />}
        </>
      }
      companion={
        companion && {
          label: "Assistant",
          isOpen: open,
          onClose: () => setOpen(false),
          closeLabel: "Close assistant",
          resizeLabel: "Resize assistant",
          width: companion.width,
          onWidthChange: onCompanionWidthChange,
          children: <AssistantThread count={companion.earlierMessages ?? 0} />,
          footer: <AssistantMessageBox draft={draft} onDraftChange={setDraft} />,
        }
      }
      footer={
        <ApplicationAccount
          name={loading ? null : "Dana Reed"}
          loadingLabel="Loading account…"
          menuLabel="Account menu"
          signOut={
            signedIn
              ? {
                  label: "Sign out",
                  pendingLabel: "Signing out…",
                  errorMessage: "Could not sign out. Try again.",
                  run: async () => {
                    throw new Error("Example failed request");
                  },
                }
              : undefined
          }
        />
      }
    >
      <ApplicationPage
        locationKey="rounds"
        breadcrumb={["Funding rounds"]}
        breadcrumbLabel="Breadcrumb"
      >
        <PageHeader title="Funding rounds" description="Prepare grant work for review." />
      </ApplicationPage>
    </ApplicationShell>
  );
};

const meta = {
  title: "Patterns/Application shell",
  component: ApplicationShell,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", controls: { include: ["name", "loading", "signedIn"] } },
  args: { name: "Alder Foundation", loading: false, signedIn: false },
  argTypes: { companion: { control: false } },
  render: (args: ShellExampleProps) => <ShellExample {...args} />,
};

export default meta;

type Story = StoryObj<ShellExampleProps>;

export const Workspace: Story = {};
export const LongWorkspaceName: Story = {
  args: { name: "Birch Community Foundation for Arts, Education and Neighbourhood Development" },
};

export const WorkspaceSwitcher: Story = {
  parameters: {
    docs: {
      description: {
        story:
          "Open workspace navigation with the current workspace marked. Compare compact rows with Action menu / Keyboard and the selection cue with Select / Open. Entries remain real links. At narrow widths the story opens the navigation drawer first.",
      },
    },
  },
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    const navigation = canvas.queryByRole("button", { name: "Open navigation" });
    if (navigation) {
      await userEvent.click(navigation);
    }

    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: `${args.name}: Switch workspace` }));
    const popup = body.getByRole("dialog", { name: "Switch workspace" });

    await waitFor(() => expect(popup).toBeVisible());
    await expect(within(popup).getByRole("link", { name: args.name })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(within(popup).getByRole("link", { name: "Birch Foundation" })).toBeVisible();
  },
};

export const WorkspaceSwitcherLongName: Story = {
  ...WorkspaceSwitcher,
  args: LongWorkspaceName.args,
  parameters: {
    docs: {
      description: {
        story:
          "The open switcher shows the full workspace name while preserving its selection cue.",
      },
    },
  },
};

const companionPlay: Story["play"] = async ({ canvasElement }) => {
  const body = within(canvasElement.ownerDocument.body);
  // A labelled region beside the page from 1400 pixels, a modal sheet below.
  const panel = await body.findByRole(
    matchesMedia("(min-width: 1400px)") ? "complementary" : "dialog",
    { name: "Assistant" },
  );
  // The modal sheet fades in.
  await waitFor(() => expect(panel).toBeVisible());
  await waitFor(() =>
    expect(within(panel).getByRole("textbox", { name: "Message" })).toHaveFocus(),
  );
};

const companionDescription = (story: string) => ({
  docs: { description: { story } },
});

export const AssistantPanel: Story = {
  args: { companion: { open: true } },
  parameters: companionDescription(
    "The companion panel at its starting 448 pixels. From 1400 pixels wide it pushes the page content aside; below that it opens as a modal sheet.",
  ),
  play: companionPlay,
};

export const AssistantPanelWithToast: Story = {
  args: { companion: { open: true } },
  parameters: companionDescription(
    "A toast stays centered on the page area beside the open panel instead of the whole window.",
  ),
  play: async (context) => {
    await companionPlay?.(context);
    showToast({ tone: "success", message: "Recommendation saved" });
    const toast = await within(context.canvasElement.ownerDocument.body).findByRole("alertdialog", {
      name: "Recommendation saved",
    });
    // The toast fades in.
    await waitFor(() => expect(toast).toBeVisible());
  },
};

export const AssistantPanelWidest: Story = {
  args: { companion: { open: true, width: 560 } },
  parameters: companionDescription(
    "The widest the panel resizes to. The modal sheet stays at most 28rem wide whatever the panel's width.",
  ),
  play: companionPlay,
};

export const AssistantPanelScrolling: Story = {
  args: { companion: { open: true, earlierMessages: 24 } },
  parameters: companionDescription(
    "A long thread scrolls in the panel's body under the header, whose divider appears once it does. The footer keeps the message box in view.",
  ),
  play: companionPlay,
};

export const AssistantPanelClosed: Story = {
  args: { companion: { open: false } },
  parameters: companionDescription(
    "Closed, the shell renders as without a panel. Opening it returns focus to this control when it closes.",
  ),
};

export const LoadingAccount: Story = { args: { loading: true } };
export const AccountMenu: Story = { args: { signedIn: true } };

export const InaccessibleWorkspace: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <ApplicationRecovery
      locationKey="unavailable"
      brand="merit"
      returnLink={
        <a href="#main">
          <Icon name="left" />
          Back to Merit
        </a>
      }
      account={
        <ApplicationAccount
          name="Dana Reed"
          loadingLabel="Loading account…"
          menuLabel="Account menu"
          signOut={{
            label: "Sign out",
            pendingLabel: "Signing out…",
            errorMessage: "Could not sign out. Try again.",
            run: async () => {
              throw new Error("Example failed request");
            },
          }}
        />
      }
    >
      <StateMessage
        title="Workspace not available"
        description="This workspace isn’t available to your account. If you expected access, contact your organization."
      />
    </ApplicationRecovery>
  ),
};
