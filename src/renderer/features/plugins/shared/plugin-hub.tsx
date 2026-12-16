import {
  ArrowPathIcon, CheckCircleIcon, ChevronDownIcon, Cog6ToothIcon, FolderIcon, LockClosedIcon, MinusCircleIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import './plugin-hub.css';

const hubCopy = {
  zh: { close: '关闭', collapse: '收起', expand: '展开', configure: '配置', openFolder: '打开文件夹', openFolderFailed: '无法打开扩展文件夹。' },
  en: { close: 'Close', collapse: 'Collapse', expand: 'Expand', configure: 'Configure', openFolder: 'Open folder', openFolderFailed: 'Could not open the extension folder.' },
};

export type PluginTone = 'violet' | 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export function PluginGroup({ title, count, children, actions, collapsible, defaultExpanded = true, searching }: {
  title: string; count: number; children: ReactNode; actions?: ReactNode;
  collapsible?: boolean; defaultExpanded?: boolean; searching?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const id = useId();
  const t = hubCopy[i18nService.getLanguage()];
  const visible = !collapsible || expanded || searching;
  const header = <>
    <strong>{title}</strong>
    {collapsible && <span className="plugin-hub-group-toggle">
      {visible ? t.collapse : t.expand}<ChevronDownIcon aria-hidden="true" />
    </span>}
    <span className="plugin-hub-count">{count}</span>
  </>;
  return <section className="plugin-hub-group">
    {(!searching || actions) && <div className="plugin-hub-group-header">
      {!searching && <h2>{collapsible
        ? <button type="button" aria-expanded={!!visible} aria-controls={id}
            onClick={() => setExpanded(value => !value)}>{header}</button>
        : header}</h2>}
      {actions && <div className="plugin-hub-group-actions">{actions}</div>}
    </div>}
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

export function PluginConfigureButton({ name, onOpen, disabled }: { name: string; onOpen(): void; disabled?: boolean }) {
  const t = hubCopy[i18nService.getLanguage()];
  const label = t.configure + ' · ' + name;
  return <button type="button" className="plugin-hub-icon-button plugin-configure" aria-haspopup="dialog"
    aria-label={label} title={label} disabled={disabled} onClick={onOpen}>
    <Cog6ToothIcon aria-hidden="true" />
  </button>;
}

export function PluginCard({ id, source, title, description, icon, tone, registered, actions, onOpen }: {
  id: string; source: string; title: string; description: string; icon: ReactNode; tone: PluginTone;
  registered: boolean; actions?: ReactNode; onOpen(): void;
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
    </div>
  </article>;
}

export function PluginDetail({ title, icon, tone, children, onClose, folderId, management, actions, className, busy,
  headerMeta, closeOnBackdrop = true, textClose }: {
  title: string; icon?: ReactNode; tone: PluginTone; children: ReactNode; onClose(): void;
  folderId?: string; management?: ReactNode; actions?: ReactNode; className?: string; busy?: boolean;
  headerMeta?: ReactNode; closeOnBackdrop?: boolean; textClose?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [folderStatus, setFolderStatus] = useState<'opening' | 'failed'>();
  const t = hubCopy[i18nService.getLanguage()];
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
  async function openFolder(id: string) {
    setFolderStatus('opening');
    const opened = await window.harness.openExtensionFolder(id).catch(() => false);
    setFolderStatus(opened ? undefined : 'failed');
  }
  return <dialog ref={dialog} className={className ? 'plugin-hub-detail ' + className : 'plugin-hub-detail'} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (!closeOnBackdrop || event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}>
    <header>
      {icon && <span className="plugin-hub-art" data-tone={tone}>{icon}</span>}
      {headerMeta
        ? <div className="plugin-hub-detail-heading"><h2 id={titleId}>{title}</h2>{headerMeta}</div>
        : <h2 id={titleId}>{title}</h2>}
      <button type="button" className={textClose ? 'plugin-hub-action' : 'plugin-hub-icon-button'}
        aria-label={t.close} title={t.close} disabled={busy} onClick={onClose}>
        {textClose ? t.close : <XMarkIcon aria-hidden="true" />}
      </button>
    </header>
    <div className="plugin-hub-detail-body">
      {children}
      {folderStatus === 'failed' && <p role="alert">{t.openFolderFailed}</p>}
    </div>
    {(folderId || management || actions) && <footer>
      {(folderId || management) && <div className="plugin-hub-detail-management">
        {folderId && <button type="button" className="plugin-hub-icon-button open-extension-folder"
          title={t.openFolder} aria-label={t.openFolder} disabled={folderStatus === 'opening'}
          onClick={() => void openFolder(folderId)}><FolderIcon aria-hidden="true" /></button>}
        {management}
      </div>}
      {actions}
    </footer>}
  </dialog>;
}
