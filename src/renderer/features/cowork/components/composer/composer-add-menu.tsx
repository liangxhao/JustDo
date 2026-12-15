import { PaperClipIcon, PlusIcon } from '@heroicons/react/24/outline';
import { useId } from 'react';
import { createPortal } from 'react-dom';

import { MAX_ATTACHMENTS } from '@shared/protocol.js';
import { attachmentLimits } from '@/features/cowork/components/composer/attachments/attachments';
import { useComposerMenu } from './composer-menu';
import { DrawioIcon } from '../../../../../../plugins/extensions/drawio/icon';
import { useLanguage } from '@/services/i18n';

const copy = {
  zh: { add: '添加', attach: '添加图片或文本文件', draw: '新建 Draw.io 画布' },
  en: { add: 'Add', attach: 'Attach images or text files', draw: 'New Draw.io diagram' },
};

export function ComposerAddMenu({ canAttach, attachmentCount, attach, draw }: {
  canAttach: boolean;
  attachmentCount: number;
  attach(): void;
  draw?: () => void;
}) {
  const t = copy[useLanguage()];
  const id = useId();
  const full = attachmentCount >= MAX_ATTACHMENTS;
  const attachmentAvailable = canAttach && !full;
  const available = attachmentAvailable || !!draw;
  const limits = attachmentLimits();
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(available, 'left');
  return <>
    <button ref={trigger} type="button" id="composer-add" disabled={!available}
      title={full ? t.add + ' · ' + limits : t.add} aria-label={t.add}
      aria-haspopup="menu" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      onClick={toggle} onKeyDown={triggerKey}><PlusIcon aria-hidden="true" /></button>
    {expanded && createPortal(<div ref={menu} id={id} className="composer-menu composer-add-menu"
      role="menu" aria-label={t.add} onKeyDown={menuKey}>
      <button type="button" role="menuitem" tabIndex={-1} id="attach-files" disabled={!attachmentAvailable} title={limits}
        onClick={() => { close(); attach(); }}><PaperClipIcon aria-hidden="true" />{t.attach}</button>
      {draw && <button type="button" role="menuitem" tabIndex={-1} id="draw-new"
        onClick={() => { close(); draw(); }}><DrawioIcon />{t.draw}</button>}
    </div>, document.body)}
  </>;
}
