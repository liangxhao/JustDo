import { XMarkIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { useLanguage } from '@/services/i18n';

export type MessageImage = { src: string; alt: string };

export function MessageImagePreview({ image, onClose }: { image: MessageImage; onClose(): void }) {
  const zh = useLanguage() === 'zh';
  const close = zh ? '关闭预览' : 'Close preview';
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog className="attachment-preview" ref={modal} aria-label={zh ? '预览图片' : 'Preview image'}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><strong>{image.alt}</strong><button type="button" aria-label={close} title={close} onClick={onClose}>
      <XMarkIcon />
    </button></header>
    <img src={image.src} alt={image.alt} />
  </dialog>, document.body);
}
