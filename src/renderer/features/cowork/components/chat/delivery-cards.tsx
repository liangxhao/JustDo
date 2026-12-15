import { ArrowUpRightIcon, DocumentIcon } from '@heroicons/react/24/outline';
import { useContext, useState } from 'react';

import { useLanguage } from '@/services/i18n';
import { WorkspaceFileIcon } from '../shared/file-type-icon';
import { FileScope, relativeFile } from './file-links';
import './delivery-cards.css';

type PresentedFile = { path: string; label?: string };
type DeliveryFile = PresentedFile & { kind?: 'file' | 'change' };
export type DragDelivery = (path: string) => Promise<boolean>;

const labels = {
  zh: { files: '交付文件', changes: '改动文件', open: '打开文件', review: '打开审阅', failed: '无法拖出此文件。' },
  en: { files: 'Delivered files', changes: 'Changed files', open: 'Open file', review: 'Open review', failed: 'Could not drag out this file.' },
};

export function presentedFiles(workspace: string | undefined, messages: readonly Pick<Snapshot['messages'][number], 'delivery'>[]) {
  const result = new Map<string, PresentedFile>();
  if (workspace) {
    for (let index = messages.length - 1; index >= 0; index--) {
      for (const file of messages[index].delivery?.files ?? []) {
        if (file.kind !== 'file') continue;
        const path = relativeFile(workspace, file.path, false);
        if (path && !result.has(path)) result.set(path, { path, label: file.label });
      }
    }
  }
  return [...result.values()];
}

export function DeliveryCards({ files, onOpen, onDrag }: {
  files: readonly DeliveryFile[]; onOpen(path: string): void; onDrag?: DragDelivery;
}) {
  const root = useContext(FileScope);
  const t = labels[useLanguage()];
  const [failed, fail] = useState(false);
  const groups = { file: new Map<string, DeliveryFile>(), change: new Map<string, DeliveryFile>() };
  for (const file of files) {
    const path = relativeFile(root, file.path, false);
    if (path) groups[file.kind ?? 'file'].set(path, file);
  }
  if (!root || (!groups.file.size && !groups.change.size)) return null;

  return <div className="chat-delivery">
    {groups.file.size > 0 && <section className="chat-delivery-cards" aria-label={t.files}>
      {[...groups.file].map(([path, file]) => {
        const name = path.split('/').at(-1)!;
        return <button type="button" className="chat-delivery-file chat-delivery-card" key={path} data-delivery-path={path}
          aria-label={t.open + ' · ' + name} title={file.label ? path + ' · ' + file.label : path}
          onClick={() => onOpen(path)} draggable={!!onDrag}
          onDragStart={onDrag ? event => {
            event.preventDefault();
            fail(false);
            void onDrag(path).then(ok => fail(!ok), () => fail(true));
          } : undefined}>
          <WorkspaceFileIcon name={name} />
          <span className="chat-delivery-name">{name}</span>
          <ArrowUpRightIcon className="chat-delivery-open" aria-hidden="true" />
        </button>;
      })}
    </section>}
    {groups.change.size > 0 && <section className="chat-delivery-changes" aria-label={t.changes}>
      <h4>{t.changes}</h4>
      {[...groups.change].map(([path, file]) => <button type="button" className="chat-delivery-path" key={path}
        data-review-path={path} title={t.review}><DocumentIcon /><span className="chat-delivery-name">{file.label ?? path}</span></button>)}
    </section>}
    {failed && <small role="alert">{t.failed}</small>}
  </div>;
}
