import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useLanguage } from '@/services/i18n';
import { permissionCopy } from './permission-copy';
import './permission-confirmation.css';

export function PermissionConfirmation({ forFutureSessions = false, cancel, confirm }: {
  forFutureSessions?: boolean; cancel(): void; confirm(): void;
}) {
  const t = permissionCopy[useLanguage()];
  const [acknowledged, acknowledge] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  const heading = useId();
  const description = useId();
  const target = forFutureSessions ? 'default-full-permission' : 'full-permission';

  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  return createPortal(<dialog ref={dialog} className="permission-confirmation"
    aria-labelledby={heading} aria-describedby={description}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel(); }}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
    onPointerDown={event => { backdrop.current = event.target === event.currentTarget; }}
    onClick={event => { if (backdrop.current && event.target === event.currentTarget) cancel(); }}>
    <header>
      <ExclamationTriangleIcon aria-hidden="true" />
      <h2 id={heading}>{t.confirm}</h2>
      <button type="button" className="permission-confirmation-close" aria-label={t.close} onClick={cancel}><XMarkIcon aria-hidden="true" /></button>
    </header>
    <p id={description}>{forFutureSessions ? t.defaultRisk : t.sessionRisk}</p>
    <label className="permission-acknowledgment">
      <input type="checkbox" id={`acknowledge-${target}`} autoFocus checked={acknowledged}
        onChange={event => acknowledge(event.target.checked)} />
      <span>{t.acknowledge}</span>
    </label>
    <footer>
      <button type="button" id={`cancel-${target}`} onClick={cancel}>{t.cancel}</button>
      <button type="button" id={`confirm-${target}`} className="primary-action"
        disabled={!acknowledged} onClick={confirm}>{t.enable}</button>
    </footer>
  </dialog>, document.body);
}
