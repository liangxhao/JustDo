import {
  ArrowDownTrayIcon,
  CheckIcon,
  CodeBracketIcon,
  ShieldCheckIcon,
  WindowIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  CoworkSessionExportFormat,
  type CoworkSessionExportOptions,
  type CoworkSessionExportProgress,
  CoworkSessionExportStage,
} from '@shared/cowork/sessionExport';
import React, { useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

interface ExportSessionModalProps {
  isOpen: boolean;
  sessionTitle: string;
  onClose: () => void;
  onExport: (
    options: CoworkSessionExportOptions,
    onProgress: (progress: CoworkSessionExportProgress) => void,
  ) => Promise<boolean>;
}

const formats = [
  {
    format: CoworkSessionExportFormat.Json,
    icon: CodeBracketIcon,
    label: 'coworkExportOpenAiFormat',
    description: 'coworkExportOpenAiFormatDescription',
    saveLabel: 'coworkExportSave',
    options: (includeRawData: boolean): CoworkSessionExportOptions => ({ includeRawData }),
  },
  {
    format: CoworkSessionExportFormat.Html,
    icon: WindowIcon,
    label: 'coworkExportHtmlFormat',
    description: 'coworkExportHtmlFormatDescription',
    saveLabel: 'coworkExportSaveHtml',
    options: (): CoworkSessionExportOptions => ({ format: CoworkSessionExportFormat.Html }),
  },
] as const;

const ExportSessionModal: React.FC<ExportSessionModalProps> = ({
  isOpen,
  sessionTitle,
  onClose,
  onExport,
}) => {
  const [selected, setSelected] = useState<(typeof formats)[number]>(formats[0]);
  const [includeRawData, setIncludeRawData] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<CoworkSessionExportProgress>();
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const selectedRadioRef = useRef<HTMLInputElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  // Keep the native radio group's single Tab stop and wrap only at the dialog boundaries.
  useDialogFocusTrap(dialogRef, selectedRadioRef, id, false, isOpen);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isExporting && dialog && dialog.ownerDocument.activeElement === dialog) saveButtonRef.current?.focus();
  }, [isExporting]);

  useEffect(() => {
    if (!isOpen) {
      setSelected(formats[0]);
      setIncludeRawData(true);
      setIsExporting(false);
      return;
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isExporting) onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isExporting, isOpen, onClose]);

  if (!isOpen) return null;

  const handleExport = async () => {
    setIsExporting(true);
    dialogRef.current?.focus();
    try {
      if (await onExport(selected.options(includeRawData), setProgress)) onClose();
    } finally {
      setProgress(undefined);
      setIsExporting(false);
    }
  };

  const progressLabel = i18nService.t(progress?.stage === CoworkSessionExportStage.ReadingHistory
    ? 'coworkExportReadingHistory'
    : progress ? 'coworkExportWritingFile' : 'coworkExportChoosingLocation');
  const { completed, total } = progress ?? {};

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    if (isExporting) {
      event.preventDefault();
      return;
    }
    const from = event.shiftKey ? closeButtonRef : saveButtonRef;
    if (event.target !== from.current && event.target !== dialogRef.current) return;
    event.preventDefault();
    const to = event.shiftKey ? saveButtonRef : closeButtonRef;
    to.current?.focus();
  };

  return (
    <Modal
      onClose={onClose}
      closeOnBackdrop={!isExporting}
      overlayClassName="fixed inset-0 z-[100] flex items-center justify-center modal-backdrop p-5 backdrop-blur-[2px]"
      className="modal-content w-full max-w-[560px] overflow-hidden rounded-[20px] border border-border/80 bg-surface shadow-modal"
    >
      <div
        ref={dialogRef}
        className="relative flex max-h-[calc(100dvh-2.5rem)] flex-col outline-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={sessionTitle ? `${id}-session` : undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent" />
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 text-primary ring-1 ring-inset ring-primary/20">
              <ArrowDownTrayIcon className="h-[22px] w-[22px]" />
            </div>
            <div className="min-w-0">
              <h2
                id={`${id}-title`}
                className="text-lg font-semibold tracking-tight text-foreground"
              >
                {i18nService.t('sessionExportMain')}
              </h2>
              <p id={`${id}-session`} className="mt-0.5 truncate text-xs text-muted" title={sessionTitle}>
                {sessionTitle}
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
            aria-label={i18nService.t('close')}
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
          <fieldset className="min-w-0 space-y-2" disabled={isExporting}>
            <legend className="mb-2 text-xs font-semibold text-secondary">
              {i18nService.t('coworkExportFormat')}
            </legend>
            {formats.map(option => {
              const checked = option.format === selected.format;
              const optionId = `${id}-${option.format}`;
              const Icon = option.icon;
              return (
                <label
                  key={option.format}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-3 transition-colors focus-within:ring-2 focus-within:ring-primary/30 ${
                    checked ? 'border-primary/40 bg-primary/[0.065]' : 'border-border hover:bg-surface-raised/60'
                  }`}
                >
                  <input
                    ref={checked ? selectedRadioRef : undefined}
                    type="radio"
                    name={`${id}-format`}
                    value={option.format}
                    checked={checked}
                    onChange={() => setSelected(option)}
                    className="sr-only"
                    aria-labelledby={`${optionId}-label`}
                    aria-describedby={`${optionId}-description`}
                  />
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    checked ? 'bg-primary/10 text-primary' : 'bg-surface-raised text-secondary'
                  }`} aria-hidden="true">
                    <Icon className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span id={`${optionId}-label`} className="block text-sm font-semibold leading-5 text-foreground">
                      {i18nService.t(option.label)}
                    </span>
                    <span id={`${optionId}-description`} className="mt-0.5 block text-xs leading-5 text-secondary">
                      {i18nService.t(option.description)}
                    </span>
                  </span>
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    checked ? 'border-primary' : 'border-border-input'
                  }`} aria-hidden="true">
                    {checked && <span className="h-2 w-2 rounded-full bg-primary" />}
                  </span>
                </label>
              );
            })}
          </fieldset>

          {selected.format === CoworkSessionExportFormat.Json && (
            <label className="group flex cursor-pointer items-start gap-3 rounded-lg px-1 py-0.5 focus-within:ring-2 focus-within:ring-primary/30">
              <input
                type="checkbox"
                checked={includeRawData}
                disabled={isExporting}
                onChange={event => setIncludeRawData(event.target.checked)}
                className="sr-only"
              />
              <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                includeRawData ? 'border-primary bg-primary text-white' : 'border-border-input bg-surface text-transparent'
              }`} aria-hidden="true">
                <CheckIcon className="h-3 w-3 stroke-[2.5]" />
              </span>
              <span className="text-sm leading-5 text-foreground">{i18nService.t('coworkExportIncludeRaw')}</span>
            </label>
          )}

          <div className="flex items-start gap-2.5 rounded-xl bg-surface-raised/55 px-3.5 py-3 text-muted ring-1 ring-inset ring-border/50">
            <ShieldCheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
            <p className="text-xs leading-5">{i18nService.t('coworkExportPrivacyNotice')}</p>
          </div>
        </div>

        <div className="shrink-0 border-t border-border/70 bg-background/35 px-5 py-3.5 sm:px-6">
          {isExporting && (
            <div className="mb-3 rounded-xl border border-border bg-surface-raised/55 px-3.5 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p role="status" className="text-sm font-medium text-foreground">{progressLabel}</p>
                {completed !== undefined && total !== undefined && (
                  <span className="shrink-0 text-xs tabular-nums text-secondary" aria-hidden="true">
                    {completed.toLocaleString()} / {total.toLocaleString()}
                  </span>
                )}
              </div>
              {progress && (
                <progress
                  aria-label={progressLabel}
                  value={total ? completed : undefined}
                  max={total || undefined}
                  className="mt-2 block h-1.5 w-full accent-primary"
                />
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isExporting}
              className="rounded-xl px-4 py-2.5 text-sm font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-50"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              ref={saveButtonRef}
              type="button"
              onClick={handleExport}
              disabled={isExporting}
              className="inline-flex min-w-[138px] items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-primary/20 transition-all hover:-translate-y-px hover:shadow-md hover:shadow-primary/20 disabled:translate-y-0 disabled:opacity-50"
            >
              <ArrowDownTrayIcon className="h-4 w-4 stroke-2" />
              {i18nService.t(isExporting ? 'coworkExportSaving' : selected.saveLabel)}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default ExportSessionModal;
