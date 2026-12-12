import './attachments.css';

import { DocumentTextIcon, PaperClipIcon, PhotoIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { type Attachment, MAX_ATTACHMENTS, type SelectedAttachment, type Upload } from '../protocol.js';
import { i18nService, useLanguage } from './i18n';

const copy = {
  zh: {
    add: '添加图片或文本文件', limits: '每条最多 4 份，PNG、JPEG、WebP 每张 4 MiB，UTF-8 文本每份 64 KiB。',
    remove: '移除', close: '关闭预览', preview: '预览', failed: '无法打开附件。', sending: '发送后，附件内容将提供给当前模型。',
    invalid: '无法添加附件，请检查文件格式、大小或移除其他草稿中的附件。',
  },
  en: {
    add: 'Attach images or text files', limits: 'Up to 4 files. PNG, JPEG or WebP up to 4 MiB each. UTF-8 text up to 64 KiB each.',
    remove: 'Remove', close: 'Close preview', preview: 'Preview', failed: 'Cannot preview this attachment.',
    sending: 'Attachments will be shared with the current model when you send.',
    invalid: 'Cannot attach files. Check their format and size or remove files from other drafts.',
  },
};

export function attachmentError() {
  const t = copy[i18nService.getLanguage()];
  return t.invalid + ' ' + t.limits;
}

export function AttachButton({ disabled, count, onClick }: { disabled: boolean; count: number; onClick(): void }) {
  const t = copy[useLanguage()];
  return <button id="attach-files" disabled={disabled || count >= MAX_ATTACHMENTS}
    aria-label={t.add} title={t.add + ' · ' + t.limits} onClick={onClick}><PaperClipIcon /></button>;
}

function Preview({ file, close }: { file: Upload; close(): void }) {
  const t = copy[useLanguage()];
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="attachment-preview" ref={ref} aria-label={t.preview + ' ' + file.name}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <strong>{file.name}</strong>
      <button type="button" aria-label={t.close} title={t.close} onClick={close}><XMarkIcon /></button>
    </header>
    {file.mediaType === 'text/plain' ? <pre>{file.data}</pre> :
      <img alt={file.name} src={'data:' + file.mediaType + ';base64,' + file.data} />}
  </dialog>;
}

type Source = {
  files: SelectedAttachment[];
  disabled: boolean;
  remove(token: string): void;
} | {
  files: Attachment[];
  sessionId: string;
  messageId: string;
};

export function AttachmentList(props: Source) {
  const t = copy[useLanguage()];
  const [preview, show] = useState<Upload>();
  const [failed, fail] = useState(false);
  const [loading, wait] = useState(false);
  const draft = 'remove' in props;
  async function open(index: number) {
    fail(false);
    wait(true);
    try {
      show('remove' in props ? props.files[index] :
        await window.harness.preview(props.sessionId, props.messageId, index));
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return <>
    <div className="attachment-list" data-attachments={draft ? 'draft' : 'history'}>
      {props.files.map(({ name, mediaType }, index) => {
        const selected = draft && props.files[index];
        return <div key={selected ? selected.token : index}>
          <button type="button" data-preview={index} disabled={loading} title={t.preview + ' ' + name}
            onClick={() => void open(index)}>
            {mediaType === 'text/plain' ? <DocumentTextIcon /> : selected ?
              <img src={'data:' + mediaType + ';base64,' + selected.data} alt="" /> : <PhotoIcon />}
            <span>{name}</span>
          </button>
          {selected && <button type="button" data-remove={index} title={t.remove + ' ' + name} disabled={props.disabled}
            aria-label={t.remove + ' ' + name} onClick={() => props.remove(selected.token)}><XMarkIcon /></button>}
        </div>;
      })}
    </div>
    {draft && <p className="attachment-note">{t.sending}</p>}
    {failed && <p role="alert">{t.failed}</p>}
    {preview && <Preview file={preview} close={() => show(undefined)} />}
  </>;
}
