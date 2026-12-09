import { useEffect, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { intakeLimits, type ApplicationPdf } from "@merit/applications/domain";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { FieldGroup } from "@merit/ui/field-group";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";

import { samplePdfKeys, type PdfUpload, type SamplePdf } from "../../../contracts/pdf-upload";

type PdfFieldProps = {
  upload: PdfUpload;
  value: ApplicationPdf[] | undefined;
  onChange: (pdfs: ApplicationPdf[]) => void;
  onPendingChange: (pending: boolean) => void;
};

export const SubmittedPdfField = (props: PdfFieldProps) => {
  const { t } = useTranslation("applicationIntake");
  const { upload, value = [], onChange } = props;
  const replacementIndex = useRef<number | null>(null);
  const pickerRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { select, pending, errors } = usePdfSelection(props, (index) => {
    replacementIndex.current = index;
  });

  useEffect(() => {
    const index = replacementIndex.current;
    if (pending || index === null) {
      return;
    }
    replacementIndex.current = null;
    if (document.activeElement === document.body) {
      pickerRefs.current[index]?.focus();
    }
  }, [pending, value]);

  const pickerRef = (index: number) => (button: HTMLButtonElement | null) => {
    pickerRefs.current[index] = button;
  };

  const picker = { mode: upload.mode, pending, onSelect: select };
  return (
    <FieldGroup legend={t("pdfs.title")} description={t("pdfs.hint")}>
      <Stack gap={2}>
        {value.map((pdf, index) => (
          <Inline key={pdf.id}>
            <Reading prose={false}>{pdf.filename}</Reading>
            <PdfPicker {...picker} pdf={pdf} triggerRef={pickerRef(index)} />
            <Button
              variant="quiet"
              isDisabled={pending}
              aria-label={t("pdfs.removeNamed", { name: pdf.filename })}
              onPress={({ target }) => {
                if (target === target.ownerDocument.activeElement) {
                  const adjacent = value[index + 1] || value.length === 1 ? index + 1 : index - 1;
                  pickerRefs.current[adjacent]?.focus();
                }
                onChange(value.filter((item) => item.id !== pdf.id));
              }}
            >
              {t("pdfs.remove")}
            </Button>
          </Inline>
        ))}
        <Inline>
          <PdfPicker {...picker} triggerRef={pickerRef(value.length)} />
        </Inline>
        {pending && <span role="status">{t("pdfs.uploading")}</span>}
        {errors.length > 0 && (
          <Notice tone="danger" appearance="inline" role="alert" as="ul">
            {errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </Notice>
        )}
      </Stack>
    </FieldGroup>
  );
};

const PdfPicker = ({
  mode,
  pdf,
  pending,
  onSelect,
  triggerRef,
}: {
  mode: PdfUpload["mode"];
  pdf?: ApplicationPdf;
  triggerRef: Ref<HTMLButtonElement>;
  pending: boolean;
  onSelect: (sources: (File | SamplePdf)[], replaceId?: string) => Promise<void>;
}) => {
  const { t } = useTranslation("applicationIntake");
  const input = useRef<HTMLInputElement>(null);
  const label = pdf
    ? t("pdfs.replaceNamed", { name: pdf.filename })
    : t(mode === "samples" ? "pdfs.addSample" : "pdfs.add");
  const trigger = (
    <Button
      ref={triggerRef}
      variant={pdf ? "quiet" : "secondary"}
      isDisabled={pending}
      aria-label={label}
      onPress={mode === "files" ? () => input.current?.click() : undefined}
    >
      {pdf ? t("pdfs.replace") : label}
    </Button>
  );
  if (mode === "samples") {
    return (
      <ActionMenu
        label={label}
        trigger={trigger}
        items={samplePdfKeys.map((key) => ({ id: key, label: t(`pdfs.samples.${key}`) }))}
        onAction={(id) => {
          const key = samplePdfKeys.find((sample) => sample === id);
          if (key) {
            void onSelect([key], pdf?.id);
          }
        }}
      />
    );
  }
  return (
    <>
      {trigger}
      <input
        hidden
        type="file"
        multiple={!pdf}
        ref={input}
        accept="application/pdf,.pdf"
        aria-label={label}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void onSelect(files, pdf?.id);
        }}
      />
    </>
  );
};

const usePdfSelection = (
  { upload, value = [], onChange, onPendingChange }: PdfFieldProps,
  onReplace: (index: number) => void,
) => {
  const { t } = useTranslation("applicationIntake");
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  useEffect(() => () => active.current?.abort(), []);

  const select = async (sources: (File | SamplePdf)[], replaceId?: string) => {
    if (active.current || !sources.length) {
      return;
    }
    const replaceIndex = value.findIndex((pdf) => pdf.id === replaceId);
    if (replaceIndex !== -1) {
      onReplace(replaceIndex);
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    onPendingChange(true);
    setErrors([]);
    const problems = new Set<string>();
    let next = value;
    for (const source of sources) {
      if (!replaceId && next.length >= intakeLimits.pdfsCount) {
        problems.add(t("pdfs.limit"));
        break;
      }
      const name = typeof source === "string" ? t(`pdfs.samples.${source}`) : source.name;
      const result = await stagePdf(upload, source, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      if (result.status !== "ok") {
        problems.add(t(`pdfs.${result.status}`, { name }));
        continue;
      }
      next = placeStagedPdf(next, result.pdf, replaceId);
      if (replaceIndex !== -1) {
        // Deduplication can shift the replacement when the existing copy was before it.
        onReplace(next.findIndex((pdf) => pdf.id === result.pdf.id));
      }
      onChange(next);
    }
    active.current = null;
    setErrors([...problems]);
    setPending(false);
    onPendingChange(false);
  };

  return { select, pending, errors };
};

/** One staged id occupies one row. Replacing with a file already listed drops the other copy. */
const placeStagedPdf = (
  current: readonly ApplicationPdf[],
  staged: ApplicationPdf,
  replaceId?: string,
) => {
  if (!replaceId) {
    return current.some((pdf) => pdf.id === staged.id)
      ? current.map((pdf) => (pdf.id === staged.id ? staged : pdf))
      : [...current, staged];
  }
  return current
    .filter((pdf) => pdf.id !== staged.id || pdf.id === replaceId)
    .map((pdf) => (pdf.id === replaceId ? staged : pdf));
};

const stagePdf = async (upload: PdfUpload, source: File | SamplePdf, signal: AbortSignal) => {
  if (typeof source !== "string") {
    if (!source.name.toLowerCase().endsWith(".pdf")) {
      return { status: "invalid" } as const;
    }
    if (source.size > intakeLimits.pdfBytes) {
      return { status: "oversized" } as const;
    }
  }
  try {
    return await upload.stage(source, signal);
  } catch {
    return { status: "unavailable" } as const;
  }
};
