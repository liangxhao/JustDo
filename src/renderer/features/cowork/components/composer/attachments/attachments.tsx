import './attachments.css';

import { DocumentTextIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { LOCAL_FILE_ATTACHMENT, type Attachment, type AttachmentPreview, type InlineAttachment, type SelectedAttachment } from '@shared/protocol.js';
import { i18nService, useLanguage } from '@/services/i18n';
import { WorkspaceFileIcon } from '../../shared/file-type-icon';
import { MessageFileCard } from '../../shared/message-file-card';

const copy = {
  zh: {
    remove: '移除', close: '关闭预览', preview: '预览', failed: '无法打开附件。',
    imageUnavailable: '当前模型仅接收文本。粘贴且没有原路径的图片会保留在对话里。',
    invalid: '无法添加附件，请确认文件可访问后重试。',
  },
  en: {
    remove: 'Remove', close: 'Close preview', preview: 'Preview', failed: 'Cannot preview this attachment.',
    imageUnavailable: 'The current model accepts text only. Pasted images without an original path are kept in the conversation.',
    invalid: 'Could not attach the files. Check that they are accessible and try again.',
  },
};

export function attachmentError() {
  return copy[i18nService.getLanguage()].invalid;
}

function Preview({ file, close }: { file: InlineAttachment; close(): void }) {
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

export function useAttachmentPreview() {
  const t = copy[useLanguage()];
  const [preview, show] = useState<InlineAttachment>();
  const [failed, fail] = useState(false);
  const [loading, wait] = useState(false);
  async function open(load: () => AttachmentPreview | Promise<AttachmentPreview>) {
    fail(false);
    wait(true);
    try {
      const result = await load();
      if (!('opened' in result)) show(result);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return { open, loading, feedback: <>
    {failed && <p role="alert">{t.failed}</p>}
    {preview && <Preview file={preview} close={() => show(undefined)} />}
  </> };
}

type Source = {
  files: SelectedAttachment[];
  sessionId: string;
  disabled: boolean;
  imageInput: boolean;
  remove(token: string): void;
} | {
  files: Attachment[];
  sessionId: string;
  messageId: string | number;
  previewAttachment?: (sessionId: string, messageId: string | number, index: number) => Promise<AttachmentPreview>;
};

export function AttachmentList(props: Source) {
  const t = copy[useLanguage()];
  const { open, loading, feedback } = useAttachmentPreview();
  if ('messageId' in props) return <>
    <div className="chat-file-cards chat-message-files" data-attachments="history">
      {props.files.map((file, index) => (
        <MessageFileCard key={index} name={file.name} data-preview={index} disabled={loading}
          title={file.mediaType === LOCAL_FILE_ATTACHMENT ? file.path : file.name}
          aria-label={t.preview + ' · ' + file.name}
          onClick={() => void open(() =>
            (props.previewAttachment ?? window.harness.preview)(props.sessionId, props.messageId, index))} />
      ))}
    </div>
    {feedback}
  </>;
  return <>
    <div className="attachment-list" data-attachments="draft">
      {props.files.map((file, index) => {
        const { name, mediaType, token } = file;
        const reference = mediaType === LOCAL_FILE_ATTACHMENT;
        return <div key={token}>
          <button type="button" data-preview={index} disabled={loading}
            title={reference ? file.path : t.preview + ' ' + name}
            onClick={() => void open(() => reference ? window.harness.previewAttachmentDraft(props.sessionId, token) : file)}>
            {reference ? <WorkspaceFileIcon name={name} /> : mediaType === 'text/plain' ? <DocumentTextIcon /> :
              <img src={'data:' + mediaType + ';base64,' + file.data} alt="" />}
            <span>{name}</span>
          </button>
          <button type="button" data-remove={index} title={t.remove + ' ' + name} disabled={props.disabled}
            aria-label={t.remove + ' ' + name} onClick={() => props.remove(token)}><XMarkIcon /></button>
        </div>;
      })}
    </div>
    {!props.imageInput && props.files.some(file => file.mediaType.startsWith('image/')) &&
      <p className="attachment-note">{t.imageUnavailable}</p>}
    {feedback}
  </>;
}
