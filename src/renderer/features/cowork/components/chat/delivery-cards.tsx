import { DocumentIcon } from '@heroicons/react/24/outline';
import { useContext, useState, type DragEventHandler } from 'react';

import { filePreviewKind } from '@shared/preview/file-preview.js';
import { useLanguage } from '@/services/i18n';
import { MessageFileCard } from '../shared/message-file-card';
import { FileScope, relativeFile } from './file-links';
import { AssistantImageGallery, AssistantMediaItem, type AssistantMedia, type DragDelivery } from './assistant-media';
import './delivery-cards.css';

type PresentedFile = { path: string; label?: string };
type DeliveryFile = PresentedFile & { kind?: 'file' | 'change' };
type Screenshot = { file: { name: string }; seq: number };

const labels = {
  zh: { files: '交付文件', changes: '改动文件', open: '打开文件', review: '打开审阅', failed: '无法拖出此文件。' },
  en: { files: 'Delivered files', changes: 'Changed files', open: 'Open file', review: 'Open review', failed: 'Could not drag out this file.' },
};

export function DeliveryCards({ sessionId, files, screenshots, onOpen, onDrag }: {
  sessionId: string; files: readonly DeliveryFile[]; screenshots: readonly Screenshot[];
  onOpen?(path: string): void; onDrag?: DragDelivery;
}) {
  const root = useContext(FileScope);
  const t = labels[useLanguage()];
  const [failed, fail] = useState(false);
  const groups = { file: new Map<string, DeliveryFile>(), change: new Map<string, DeliveryFile>() };
  for (const file of files) {
    const path = relativeFile(root, file.path, false);
    if (path) groups[file.kind ?? 'file'].set(path, file);
  }
  const images: AssistantMedia[] = screenshots.map(({ file, seq }) => ({ name: file.name, kind: 'image', seq }));
  const players: AssistantMedia[] = [];
  if (root) for (const path of groups.file.keys()) {
    const kind = filePreviewKind(path);
    if (kind !== 'image' && kind !== 'audio' && kind !== 'video') continue;
    groups.file.delete(path);
    const item = { kind, workspace: root, path, name: path.split('/').at(-1)! };
    (kind === 'image' ? images : players).push(item);
  }
  if (!images.length && !players.length && !groups.file.size && !groups.change.size) return null;

  function drag(path: string): DragEventHandler<HTMLButtonElement> | undefined {
    if (!onDrag) return;
    return event => {
      event.preventDefault();
      fail(false);
      void onDrag(path).then(ok => fail(!ok), () => fail(true));
    };
  }

  return <div className="chat-delivery">
    <AssistantImageGallery images={images} sessionId={sessionId} onOpen={onOpen} onDragStart={drag} />
    {players.map(item => <AssistantMediaItem key={item.path} item={item} sessionId={sessionId} onOpen={onOpen} onDragStart={drag} />)}
    {groups.file.size > 0 && <section className="chat-delivery-cards chat-file-cards" aria-label={t.files}>
      {[...groups.file].map(([path, file]) => {
        const name = path.split('/').at(-1)!;
        return <MessageFileCard name={name} className="chat-delivery-file" key={path} data-delivery-path={path}
          aria-label={t.open + ' · ' + name} title={file.label ? path + ' · ' + file.label : path}
          onClick={() => onOpen?.(path)} draggable={!!onDrag} onDragStart={drag(path)} />;
      })}
    </section>}
    {groups.change.size > 0 && <section className="chat-delivery-changes" aria-label={t.changes}>
      <h4>{t.changes}</h4>
      {[...groups.change].map(([path, file]) => <button type="button" className="chat-delivery-path" key={path}
        data-review-path={path} title={t.review}><DocumentIcon /><span className="chat-file-name">{file.label ?? path}</span></button>)}
    </section>}
    {failed && <small role="alert">{t.failed}</small>}
  </div>;
}
