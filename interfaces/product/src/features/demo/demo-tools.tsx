import { useQuery } from "@tanstack/react-query";
import { useHydrated, useLocation, useRouter } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { clearDrafts } from "@merit/drafts";

import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { useDemoReset } from "./controllers/use-demo-reset";
import { demoOptions, startDemoData } from "./data/demo";
import { enterDemo } from "./demo-entry";
import { DemoToolsView } from "./views/demo-tools";

const Guidance = createContext({ open: false, setOpen: (_open: boolean) => {} });

export const DemoGuidance = ({ children }: { children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const introduced = useRef(false);
  const search = useLocation({ select: (location) => location.searchStr });
  const pathname = useLocation({ select: (location) => location.pathname });

  // Back and forward navigate too: the guide never stays over a page it was not opened for, and
  // focus moves to main once the guide's focus scope has restored its trigger, as the shell does.
  const closeIfOpen = useEffectEvent(() => {
    if (open) {
      setOpen(false);
      requestAnimationFrame(() => document.getElementById("main")?.focus({ preventScroll: true }));
    }
  });
  useEffect(() => closeIfOpen(), [pathname]);

  useEffect(() => {
    if (introduced.current) {
      return;
    }
    introduced.current = true;
    setOpen(new URLSearchParams(search).get("guide") === "workshop");
  }, [search]);

  return <Guidance value={{ open, setOpen }}>{children}</Guidance>;
};

export const DemoTools = ({
  workspace,
}: {
  workspace: { id: string; slug: string; demoExpiresAt?: string | null };
}) => {
  const { open, setOpen } = useContext(Guidance);
  const { draftScope } = useContext(WorkspaceNavigationContext);
  const hydrated = useHydrated();
  const router = useRouter();
  const demo = useQuery({ ...demoOptions(workspace.slug), enabled: open });
  const guide =
    demo.data?.status === "ready" && demo.data.workspaceSlug === workspace.slug
      ? demo.data.guide
      : undefined;
  const reset = useDemoReset(workspace.id, startDemoData, async (ready) => {
    if (draftScope) {
      await clearDrafts(draftScope);
    }
    enterDemo(router, ready);
  });

  return (
    <DemoToolsView
      workspace={workspace}
      hydrated={hydrated}
      open={open}
      setOpen={setOpen}
      guide={guide}
      loading={demo.isPending}
      retry={() => {
        void demo.refetch();
      }}
      reset={reset}
    />
  );
};
