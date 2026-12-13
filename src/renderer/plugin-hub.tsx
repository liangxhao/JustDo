import {
  ArrowPathIcon, CheckCircleIcon, ChevronDownIcon, LockClosedIcon, MinusCircleIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { i18nService } from './i18n';
import './plugin-hub.css';

const hubCopy = {
  zh: { close: '关闭', collapse: '收起', expand: '展开' },
  en: { close: 'Close', collapse: 'Collapse', expand: 'Expand' },
};

export type PluginTone = 'violet' | 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export function PluginGroup({ title, count, children, collapsible, forceExpanded }: {
  title: string; count: number; children: ReactNode; collapsible?: boolean; forceExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  const t = hubCopy[i18nService.getLanguage()];
  const visible = !collapsible || expanded || forceExpanded;
  const header = <>
    <strong>{title}</strong>
    {collapsible && !forceExpanded && <span className="plugin-hub-group-toggle">
      {visible ? t.collapse : t.expand}<ChevronDownIcon aria-hidden="true" />
    </span>}
    <span className="plugin-hub-count">{count}</span>
  </>;
  return <section className="plugin-hub-group">
    <h2>{collapsible && !forceExpanded
      ? <button type="button" aria-expanded={!!visible} aria-controls={id}
          onClick={() => setExpanded(value => !value)}>{header}</button>
      : header}</h2>
    <div id={id} hidden={!visible}>{children}</div>
  </section>;
}

export function PluginState({ label, checked, locked, disabled, busy, onToggle }: {
  label: string; checked: boolean; locked?: boolean; disabled?: boolean; busy?: boolean; onToggle?: () => void;
}) {
  const Icon = busy ? ArrowPathIcon : checked ? CheckCircleIcon : MinusCircleIcon;
  return locked || !onToggle
    ? <span className="plugin-hub-state" role="img" aria-label={label} title={label} data-checked={checked} data-busy={busy}>
        <Icon aria-hidden="true" strokeWidth={1.75} />
        {locked && <LockClosedIcon className="plugin-hub-lock" aria-hidden="true" />}
      </span>
    : <button type="button" className="plugin-hub-state" role="switch" aria-checked={checked} aria-busy={busy}
        data-checked={checked} data-busy={busy} disabled={disabled} aria-label={label} title={label} onClick={onToggle}>
        <Icon aria-hidden="true" strokeWidth={1.75} />
      </button>;
}

export function PluginCard({ id, source, title, description, icon, tone, registered, actions, footer, onOpen }: {
  id: string; source: string; title: string; description: string; icon: ReactNode; tone: PluginTone;
  registered: boolean; actions?: ReactNode; footer?: ReactNode; onOpen(): void;
}) {
  return <article className="plugin-hub-card" data-plugin-id={id} data-plugin-source={source} data-registered={registered}>
    <button type="button" className="plugin-hub-card-opener" aria-haspopup="dialog" aria-label={title} title={description} onClick={onOpen} />
    <span className="plugin-hub-art" data-tone={tone}>{icon}</span>
    <div className="plugin-hub-meta">
      <div className="plugin-hub-card-header">
        <h3 className="plugin-hub-card-title" title={title}>{title}</h3>
        {actions && <div className="plugin-hub-card-actions">{actions}</div>}
      </div>
      <p className="plugin-hub-description" title={description}>{description}</p>
      {footer && <div className="plugin-hub-card-footer">{footer}</div>}
    </div>
  </article>;
}

export function PluginDetail({ title, icon, tone, children, onClose, actions }: {
  title: string; icon: ReactNode; tone: PluginTone; children: ReactNode; onClose(): void; actions?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = hubCopy[i18nService.getLanguage()].close;
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('[data-dialog-focus]')?.focus();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return <dialog ref={dialog} className="plugin-hub-detail" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}>
    <header>
      <span className="plugin-hub-art" data-tone={tone}>{icon}</span>
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="plugin-hub-icon-button" aria-label={close} title={close} onClick={onClose}>
        <XMarkIcon aria-hidden="true" />
      </button>
    </header>
    <div className="plugin-hub-detail-body">{children}</div>
    {actions && <footer>{actions}</footer>}
  </dialog>;
}
