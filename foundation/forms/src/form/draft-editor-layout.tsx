import type { ReactNode, Ref } from "react";

import { SectionHeader } from "@merit/ui/section-header";

export type DraftEditorSlots = {
  summary: ReactNode;
  headingRef: Ref<HTMLHeadingElement>;
  editor: ReactNode;
  action: ReactNode;
  recoveryAction: ReactNode;
  closeAction: ReactNode;
};

/** Renders a draft editor inline or supplies the same slots to a composing workspace. */
export const DraftEditorLayout = ({
  children,
  headerClassName,
  title,
  ...slots
}: DraftEditorSlots & {
  children?: (slots: DraftEditorSlots) => ReactNode;
  headerClassName?: string;
  title: string;
}) =>
  children ? (
    children(slots)
  ) : (
    <>
      <div className={headerClassName}>
        <SectionHeader headingRef={slots.headingRef} title={title} aside={slots.action} />
      </div>
      {slots.summary}
      {slots.editor}
    </>
  );
