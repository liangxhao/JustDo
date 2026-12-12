import { ArrowTurnDownRightIcon, PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useEffect, useId, useRef, useState } from 'react';

import type { QueuedInputCard, QueuedInputDetail } from '@/libs/openclaw-chat/gateway/input/chat-pending-inputs';
import { type QueuedInputEditAction, QueuedInputOutcomeUnknownError } from '@/libs/openclaw-chat/gateway/input/chat-queued-input-steering';
import { i18nService } from '@/services/i18n';

import { QueuedInputMessage } from './QueuedInputMessage';

export function QueuedInputCards({
  items,
  onWithdraw,
  onSteer,
  onSendNow,
  onEdit,
  getEditText,
  onEditTextChange,
  hasActiveRun = false,
  getDetail,
  workingDirectory,
}: {
  items: QueuedInputCard[];
  onWithdraw: (id: string) => Promise<void>;
  onSteer?: (id: string, restore: boolean) => Promise<void>;
  onSendNow?: (inputId: string) => Promise<void>;
  onEdit?: (id: string, action: QueuedInputEditAction) => Promise<void>;
  getEditText?: (id: string) => string | undefined;
  onEditTextChange?: (id: string, text: string) => void;
  hasActiveRun?: boolean;
  workingDirectory?: string;
  getDetail?: (id: string) => QueuedInputDetail | null;
}) {
  const pendingActions = useRef(new Map<string, 'steer' | 'other'>());
  const [busy, setBusy] = useState(new Map(pendingActions.current));
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const detailId = useId();
  const expanded = items.find(item => item.id === expandedId && !item.steeringStatus && !item.editing);
  const detail = expanded && getDetail ? getDetail(expanded.id) : null;
  const queuedCount = items.filter(item =>
    item.editing ? item.editing.status === 'queued' : !item.steeringStatus && !item.waitingSteer,
  ).length;
  const isEditing = items.some(item => item.editing);
  if (!items.length) return null;

  const runAction = async (id: string, action: () => Promise<void>, kind: 'steer' | 'other' = 'other') => {
    if (pendingActions.current.has(id)) return;
    pendingActions.current.set(id, kind);
    setBusy(new Map(pendingActions.current));
    try {
      await action();
    } catch (error) {
      if (error instanceof QueuedInputOutcomeUnknownError) return;
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      pendingActions.current.delete(id);
      setBusy(new Map(pendingActions.current));
    }
  };

  const renderSendNow = ({ id, steerNowInputId }: QueuedInputCard) => {
    if (!onSendNow || !steerNowInputId) return null;
    return (
      <button
        type="button"
        onClick={() => void runAction(id, () => onSendNow(steerNowInputId))}
        disabled={busy.has(id)}
        title={i18nService.t('coworkQueueSendNowTitle')}
        className="h-7 shrink-0 rounded px-1.5 text-xs text-primary transition-colors hover:bg-surface focus-visible:outline-primary disabled:opacity-40"
      >
        {i18nService.t('coworkQueueSendNow')}
      </button>
    );
  };

  return (
    <section
      aria-label={i18nService.t('coworkQueuedInputs')}
      className="relative mx-3 -mb-3 overflow-hidden rounded-t-2xl border border-b-0 border-border bg-surface-raised pb-3"
    >
      {queuedCount > 0 && (
        <div className="sr-only" role="status">
          {i18nService.t('coworkQueuedInputsCount').replace('{count}', String(queuedCount))}
        </div>
      )}
      <ul className={`divide-y divide-border/50 overflow-y-auto px-2 ${isEditing ? 'max-h-72' : 'max-h-36'}`}>
        {items.map(item => item.editing && onEdit ? (
          <li key={item.id} className="min-w-0 px-1.5 py-2">
            <QueuedInputEditor
              initialText={getEditText?.(item.id) ?? ''}
              editor={item.editing}
              pending={busy.has(item.id)}
              onTextChange={text => onEditTextChange?.(item.id, text)}
              onSubmit={action => void runAction(item.id, () => onEdit(item.id, action))}
            />
          </li>
        ) : (
          <li key={item.id} className="flex min-h-9 min-w-0 items-center gap-2 px-1.5">
            {item.steeringStatus ? (
              <span className="min-w-0 flex-1 truncate py-1.5 text-[13px] text-foreground">
                {item.text || i18nService.t('coworkQueuedAttachment')}
              </span>
            ) : (
              <button
                type="button"
                className="min-w-0 flex-1 truncate rounded py-1.5 text-left text-[13px] font-medium text-foreground hover:underline focus-visible:outline-primary"
                title={i18nService.t(expandedId === item.id ? 'coworkQueueCollapse' : 'coworkQueueView')}
                aria-expanded={expandedId === item.id}
                aria-controls={expandedId === item.id ? detailId : undefined}
                onClick={() => setExpandedId(current => current === item.id ? null : item.id)}
              >
                {item.text || i18nService.t('coworkQueuedAttachment')}
              </button>
            )}
            {(!onSendNow || !item.steerNowInputId) && (item.steeringAcknowledged || busy.get(item.id) === 'steer') && (
              <span role="status" className="shrink-0 text-xs text-muted">
                {i18nService.t(item.steeringAcknowledged ? 'coworkQueueSteering' : 'coworkQueueSending')}
              </span>
            )}
            {renderSendNow(item)}
            {onSteer && (((item.canSteer || item.awaitingSteer) && hasActiveRun) || item.steeringStatus === 'withdrawn') && (
              <button
                type="button"
                onClick={() => void runAction(item.id, () => onSteer(item.id, item.steeringStatus === 'withdrawn'), 'steer')}
                disabled={busy.has(item.id) || item.awaitingSteer}
                title={i18nService.t(item.awaitingSteer ? 'coworkQueueSteerConfirming' : item.steeringStatus === 'withdrawn'
                  ? 'coworkQueueSteerRestore' : 'coworkQueueSteerTitle')}
                className="flex h-7 shrink-0 items-center gap-1 rounded px-1.5 text-xs text-secondary transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-primary disabled:opacity-40"
              >
                <ArrowTurnDownRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
                {i18nService.t(item.steeringStatus === 'withdrawn' ? 'coworkQueueSteerRestore' : 'coworkQueueSteer')}
              </button>
            )}
            {item.canEdit && onEdit && (
              <button
                type="button"
                onClick={() => void runAction(item.id, () => onEdit(item.id, { kind: 'begin' }))}
                disabled={busy.has(item.id) || isEditing}
                aria-label={i18nService.t('coworkQueueEdit')}
                title={i18nService.t('coworkQueueEdit')}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-primary disabled:opacity-40"
              >
                <PencilSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            {item.canWithdraw && (
              <button
                type="button"
                onClick={() => void runAction(item.id, () => onWithdraw(item.id))}
                disabled={busy.has(item.id)}
                aria-label={i18nService.t(item.steeringStatus ? 'coworkQueueSteerDismiss' : 'coworkQueueWithdraw')}
                title={i18nService.t(item.steeringStatus ? 'coworkQueueSteerDismiss' : 'coworkQueueWithdraw')}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-primary disabled:opacity-40"
              >
                <TrashIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {expanded && (
        <div
          id={detailId}
          role="region"
          aria-label={i18nService.t('coworkQueueView')}
          tabIndex={0}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              const section = event.currentTarget.closest('section');
              setExpandedId(null);
              section?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
            }
          }}
          className="max-h-64 overflow-y-auto border-t border-border px-3 py-3 text-sm text-foreground focus-visible:outline-primary"
        >
          {!detail ? (
            <p className="text-xs text-secondary">{i18nService.t('coworkQueueDetailUnavailable')}</p>
          ) : (
            <>
              {detail.truncated && <p role="status" className="mb-2 text-xs text-secondary">{i18nService.t('coworkQueueDetailTruncated')}</p>}
              <QueuedInputMessage key={expanded.id} message={detail.message} workingDirectory={workingDirectory} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

function QueuedInputEditor({
  initialText, editor, pending, onTextChange, onSubmit,
}: {
  initialText: string;
  editor: NonNullable<QueuedInputCard['editing']>;
  pending: boolean;
  onTextChange: (text: string) => void;
  onSubmit: (action: Exclude<QueuedInputEditAction, { kind: 'begin' }>) => void;
}) {
  const [text, setText] = useState(initialText);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { textarea.current?.focus(); }, []);
  const uncertain = editor.status === 'send-unknown' || editor.status === 'withdrawal-unknown';
  const canSave = !pending && !uncertain && editor.status !== 'edit-stale';

  return (
    <form
      className="space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-2.5"
      onSubmit={event => {
        event.preventDefault();
        if (canSave) onSubmit({ kind: 'save', text });
      }}
    >
      <textarea
        ref={textarea}
        rows={3}
        aria-label={i18nService.t('coworkQueueEdit')}
        className="block w-full resize-y rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-primary"
        value={text}
        readOnly={pending || uncertain}
        onChange={event => {
          setText(event.target.value);
          onTextChange(event.target.value);
        }}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!uncertain && (editor.status === 'edit-stale' || editor.movesBehindQueuedInputs) && (
          <span role="status" className="mr-auto text-xs text-muted">
            {i18nService.t(editor.status === 'edit-stale'
              ? 'coworkQueueEditStale' : editor.status === 'withdrawn'
                ? 'coworkQueueEditRestorePositionHint' : 'coworkQueueEditPositionHint')}
          </span>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => onSubmit({ kind: 'cancel' })}
          className="rounded px-2 py-1 text-xs text-secondary hover:bg-surface disabled:opacity-40"
        >
          {i18nService.t(editor.status === 'withdrawn' ? 'coworkQueueEditRestore' : uncertain || editor.status === 'edit-stale'
            ? 'coworkQueueEditClose' : 'coworkQueueEditCancel')}
        </button>
        <button
          type="submit"
          disabled={!canSave}
          className="rounded bg-primary px-2.5 py-1 text-xs text-white disabled:opacity-40"
        >
          {i18nService.t('coworkQueueEditSave')}
        </button>
      </div>
    </form>
  );
}
