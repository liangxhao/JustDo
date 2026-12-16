import { useLayoutEffect, useRef, useState } from 'react';

import { useLanguage } from '@/services/i18n';

const labels = {
  zh: {
    edit: '编辑最后一条消息', remove: '删除最后一条消息', field: '编辑消息内容', cancel: '取消', send: '发送',
    title: '删除最后一条消息？', confirm: '确认',
    description: '将从当前会话删除这条消息及其后的回复。已经执行的操作仍然生效。',
  },
  en: {
    edit: 'Edit last message', remove: 'Delete last message', field: 'Edit message content', cancel: 'Cancel', send: 'Send',
    title: 'Delete the last message?', confirm: 'Confirm',
    description: 'This removes the message and the replies after it from this conversation. Actions already executed remain in effect.',
  },
};

export function UserMessageActions({ edit, remove }: { edit(): void; remove(): void }) {
  const t = labels[useLanguage()];
  return <span className="user-message-actions">
    <button type="button" className="user-message-action chat-edit" title={t.edit} aria-label={t.edit} onClick={edit}>
      <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m16.86 3.49 3.65 3.65M5 19l3.9-.78L19.6 7.52a2.58 2.58 0 0 0-3.65-3.65L5.25 14.57 5 19Z" />
      </svg>
    </button>
    <button type="button" className="user-message-action chat-message-delete" title={t.remove} aria-label={t.remove} onClick={remove}>
      <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 10v6m4-6v6" />
      </svg>
    </button>
  </span>;
}

export function UserMessageEditor({ text, attachments, cancel, submit }: {
  text: string; attachments: boolean; cancel(): void; submit(text: string): Promise<boolean>;
}) {
  const t = labels[useLanguage()];
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const [draft, setDraft] = useState(text);
  const [pending, setPending] = useState(false);
  const canSend = !!(draft.trim() || attachments);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.setSelectionRange(text.length, text.length);
  }, [text]);
  async function save() {
    if (!canSend || sending.current) return;
    sending.current = true;
    setPending(true);
    try { if (await submit(draft)) cancel(); }
    finally { sending.current = false; setPending(false); }
  }
  return <div className="user-message-editor">
    <textarea ref={input} className="user-message-editor__input" aria-label={t.field} value={draft} disabled={pending}
      onChange={event => setDraft(event.currentTarget.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); cancel(); }
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (!event.repeat) void save(); }
      }} />
    <div className="user-message-editor__actions">
      <button type="button" disabled={pending} onClick={cancel}>{t.cancel}</button>
      <button type="button" className="user-message-editor__submit" disabled={pending || !canSend} onClick={() => void save()}>{t.send}</button>
    </div>
  </div>;
}

export function UserMessageDeleteDialog({ cancel, confirm }: { cancel(): void; confirm(): void }) {
  const t = labels[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="model-settings user-message-delete-dialog" aria-labelledby="message-delete-title"
    aria-describedby="message-delete-description" onClose={cancel}
    onPointerDown={event => { backdropPress.current = event.target === event.currentTarget; }}
    onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) cancel();
      backdropPress.current = false;
    }}>
    <form onSubmit={event => { event.preventDefault(); confirm(); }}>
      <header><h2 id="message-delete-title">{t.title}</h2></header>
      <p id="message-delete-description">{t.description}</p>
      <footer>
        <button type="button" onClick={cancel}>{t.cancel}</button>
        <button type="submit" className="user-message-delete-confirm">{t.confirm}</button>
      </footer>
    </form>
  </dialog>;
}
