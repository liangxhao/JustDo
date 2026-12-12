import { DocumentTextIcon, QueueListIcon, RectangleGroupIcon } from '@heroicons/react/24/outline';
import type { SkillWorkshopDraftPreview } from '@shared/plugins/skillWorkshop';
import { useMemo, useState } from 'react';

import { buildEditDiffHunk } from '@/libs/openclaw-chat/model/tools/edit-tool-diff';
import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);
const fileModes = [
  { value: 'diff', label: 'skillWorkshopDraftDiff', Icon: RectangleGroupIcon },
  { value: 'full', label: 'skillWorkshopDraftFull', Icon: QueueListIcon },
] as const;
type FileMode = (typeof fileModes)[number]['value'];

const lineStyles = {
  added: { marker: '+', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  removed: { marker: '−', className: 'bg-red-500/10 text-red-700 dark:text-red-300' },
  context: { marker: ' ', className: '' },
  omitted: { marker: '…', className: 'text-secondary' },
} as const;

// Gateway file reads decode UTF-8, which cannot represent arbitrary binary bytes.
const binaryExtension = /\.(?:avif|bmp|gif|ico|jpe?g|png|tiff?|webp|pdf|zip|gz|7z|woff2?|ttf|otf|mp3|mp4|wav|ogg|wasm)$/i;
const undecodable = /[\u0000\ufffd]/u;
const MAX_DIFF_INPUT_LINES = 8_000;

function isBinaryDraftFile(file: SkillWorkshopDraftPreview): boolean {
  return binaryExtension.test(file.filePath) || undecodable.test(file.content);
}

export function isDraftPreviewUnavailable(draft: SkillWorkshopDraftPreview): boolean {
  return isBinaryDraftFile(draft) || undecodable.test(draft.before ?? '');
}

function exceedsDiffInputBudget(text: string): boolean {
  let lines = 1;
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index);
    if (character === 13 && text.charCodeAt(index + 1) === 10) index++;
    if ((character === 10 || character === 13) && ++lines > MAX_DIFF_INPUT_LINES) return true;
  }
  return false;
}

interface Props {
  draft: SkillWorkshopDraftPreview;
  disabled: boolean;
  onFileChange: (filePath: string) => void;
}

export default function SkillWorkshopDraftFiles({ draft, disabled, onFileChange }: Props) {
  const [mode, setMode] = useState<FileMode>('diff');
  const { files, live } = draft.context;
  const compare = live && mode === 'diff';
  const binary = isBinaryDraftFile(draft);
  const before = draft.before ?? '';
  const canCompare = compare && !binary && !undecodable.test(before);
  const difference = useMemo(() => {
    if (!canCompare) return null;
    if (before === draft.content) return 'unchanged';
    return exceedsDiffInputBudget(before) || exceedsDiffInputBudget(draft.content)
      ? 'large'
      : buildEditDiffHunk({ oldText: before, newText: draft.content });
  }, [canCompare, before, draft.content]);
  const emptyChange = draft.before === null ? 'skillWorkshopDraftNewEmptyFile' : 'skillWorkshopDraftNoLineChanges';

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-w-0 items-center gap-2 text-secondary">
          <DocumentTextIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          {files.length === 1 ? (
            <code className="break-all text-xs text-foreground">{draft.filePath}</code>
          ) : (
            <select
              aria-label={t('skillWorkshopFile')}
              className="min-w-0 max-w-full rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-xs text-foreground focus-visible:outline-primary"
              value={draft.filePath}
              disabled={disabled}
              onChange={event => onFileChange(event.target.value)}
            >
              {files.map(filePath => (
                <option key={filePath} value={filePath}>{filePath}</option>
              ))}
            </select>
          )}
        </label>
        {live && !binary && (
          <div
            className="ml-auto inline-flex items-center gap-0.5 rounded-md bg-background p-0.5"
            role="group"
            aria-label={t('skillWorkshopDraftView')}
          >
            {fileModes.map(({ value, label, Icon }) => (
              <button
                key={value}
                type="button"
                className={'rounded px-1.5 py-1 text-secondary hover:bg-surface-raised focus-visible:outline-primary ' +
                  (mode === value ? 'bg-surface !text-primary shadow-sm' : '')}
                aria-label={t(label)}
                title={t(label)}
                aria-pressed={mode === value}
                disabled={disabled}
                onClick={() => setMode(value)}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
      <pre
        aria-label={t(compare ? 'skillWorkshopDraftDiff' : 'skillWorkshopDraftFull')}
        className="h-[min(42vh,24rem)] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background py-3 font-mono text-[13px] leading-6 select-text"
      >
        {binary || (compare && difference === null) ? (
          <span className="px-4 text-secondary">{t('skillWorkshopDraftPreviewUnavailable')}</span>
        ) : difference === 'large' ? (
          <span className="px-4 text-secondary">{t('skillWorkshopDraftLargeDiff')}</span>
        ) : difference === 'unchanged' ? (
          <span className="px-4 text-secondary">{t(emptyChange)}</span>
        ) : difference ? (
          difference.addedCount || difference.removedCount ? difference.lines.map((line, index) => (
            <span key={index} className={'flex min-h-6 items-start gap-2 px-3 ' + lineStyles[line.kind].className}>
              <span className="w-3 shrink-0 select-none">{lineStyles[line.kind].marker}</span>
              <span className="min-w-0">{line.text}</span>
            </span>
          )) : (
            <span className="px-4 text-secondary">{t(emptyChange)}</span>
          )
        ) : (
          <span className="block px-4">{draft.content || t('skillWorkshopNoContent')}</span>
        )}
      </pre>
    </div>
  );
}
