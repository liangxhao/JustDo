import {
  ArchiveBoxIcon, ArrowDownTrayIcon, BookmarkIcon, EnvelopeIcon, DocumentDuplicateIcon, InformationCircleIcon, PencilSquareIcon,
  Square2StackIcon, TrashIcon,
} from '@heroicons/react/24/outline';
import { type KeyboardEvent, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { ChatGroup } from '@shared/protocol.js';
import './session-menu.css';

export type SessionMenuAction = 'batch' | 'details' | 'diagnostics' | 'pin' | 'rename' | 'copyId' | 'export' | 'duplicate' | 'delete' | 'archive' | 'unread';

function BatchIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 6h10M11 12h10M11 18h10M3 6l2 2 4-4m-6 8 2 2 4-4m-6 8 2 2 4-4" />
  </svg>;
}

const actions = [
  { key: 'batch', id: 'batch-select', Icon: BatchIcon },
  { key: 'details', id: 'session-details', Icon: InformationCircleIcon },
  { key: 'diagnostics', id: 'session-diagnostics', Icon: InformationCircleIcon },
  { key: 'pin', id: 'pin-chat', Icon: BookmarkIcon },
  { key: 'rename', id: 'rename-chat', Icon: PencilSquareIcon, strokeWidth: 2 },
  { key: 'copyId', id: 'copy-session-id', Icon: DocumentDuplicateIcon },
  { key: 'export', id: 'export-chat', Icon: ArrowDownTrayIcon },
  { key: 'duplicate', id: 'duplicate-chat', Icon: Square2StackIcon },
  { key: 'unread', id: 'mark-session-unread', Icon: EnvelopeIcon },
  { key: 'archive', id: 'archive-chat', Icon: ArchiveBoxIcon },
] as const;

const margin = 8;

function focusRow(menu: HTMLDivElement, row?: HTMLButtonElement | null) {
  if (!row) return;
  row.focus({ preventScroll: true });
  const bounds = menu.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  if (item.top < bounds.top) menu.scrollTop += item.top - bounds.top;
  else if (item.bottom > bounds.bottom) menu.scrollTop += item.bottom - bounds.bottom;
}

function focusGroupRow(menu: HTMLDivElement) {
  focusRow(menu, menu.querySelector<HTMLButtonElement>('.session-group-option[aria-checked=true]')
    ?? menu.querySelector<HTMLButtonElement>('.session-group-option'));
}

export function SessionMenu({ anchor, label, labels, pinned, groups, groupId, disabled, hidden, onAction, onMove, onDismiss }: {
  anchor: { x: number; y: number; trigger: HTMLElement };
  label: string;
  labels: Record<SessionMenuAction | 'move' | 'none', string>;
  pinned: boolean;
  groups: ChatGroup[];
  groupId?: string;
  disabled?: Partial<Record<SessionMenuAction, string>>;
  hidden?: readonly SessionMenuAction[];
  onAction(action: SessionMenuAction): void;
  onMove(groupId: string): void;
  onDismiss(): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const move = useRef<HTMLButtonElement>(null);
  const submenuId = useId();
  const [groupsOpen, showGroups] = useState(false);
  const closeTimer = useRef<number>();
  const focusGroup = useRef(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const { x, y, trigger } = anchor;

  const clearTimer = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, []);

  function openGroups() {
    clearTimer();
    showGroups(true);
  }

  function leaveGroups() {
    clearTimer();
    closeTimer.current = window.setTimeout(() => showGroups(false), 100);
  }

  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const place = () => {
      const { width, height } = node.getBoundingClientRect();
      node.style.left = Math.max(margin, Math.min(x, window.innerWidth - width - margin)) + 'px';
      node.style.top = Math.max(margin, Math.min(y + 4, window.innerHeight - height - margin)) + 'px';
      node.dataset.sessionMenuBounds = [node.style.left, node.style.top, width, height].join(':');
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target) && !trigger.contains(event.target)) dismiss.current();
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || event.target.contains(trigger)) dismiss.current();
    };
    const resize = () => dismiss.current();

    place();
    focusRow(node, node.querySelector<HTMLButtonElement>('button:enabled'));
    const observer = new ResizeObserver(place);
    observer.observe(node);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      clearTimer();
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [x, y, trigger, clearTimer]);

  const showSubmenu = groupsOpen && groups.length > 0;
  useLayoutEffect(() => {
    const node = menu.current;
    if (showSubmenu && focusGroup.current && node) {
      focusGroup.current = false;
      focusGroupRow(node);
    }
  }, [showSubmenu]);

  function enterGroups() {
    if (showSubmenu && menu.current) {
      clearTimer();
      focusGroupRow(menu.current);
    } else {
      focusGroup.current = true;
      openGroups();
    }
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
      trigger.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'ArrowRight' && event.target === move.current) {
      event.preventDefault();
      event.stopPropagation();
      enterGroups();
      return;
    }
    if (event.key === 'ArrowLeft' && event.target instanceof Element && event.target.closest('.session-group-option')) {
      event.preventDefault();
      event.stopPropagation();
      clearTimer();
      showGroups(false);
      focusRow(event.currentTarget, move.current);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const start = current === -1 && direction < 0 ? 0 : current;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (start + direction + items.length) % items.length;
    focusRow(event.currentTarget, items[index]);
  }

  return createPortal(<div className="session-menu" role="menu" aria-label={label} ref={menu} onKeyDown={keys}
    onContextMenu={event => {
      event.preventDefault();
      onDismiss();
      trigger.focus({ preventScroll: true });
    }}>
    {actions.filter(({ key }) => !hidden?.includes(key)).map(({ key, id, Icon, ...iconProps }) =>
      <button key={key} type="button" role="menuitem" tabIndex={-1} id={id}
        disabled={disabled?.[key] !== undefined} title={disabled?.[key]} onClick={() => onAction(key)}>
        <Icon aria-hidden="true" fill={key === 'pin' && pinned ? 'currentColor' : 'none'} {...iconProps} />
        <span>{labels[key]}</span>
      </button>)}
    {groups.length > 0 && <button ref={move} type="button" role="menuitem" tabIndex={-1} id="move-group"
      aria-expanded={showSubmenu} aria-controls={showSubmenu ? submenuId : undefined}
      onMouseEnter={openGroups} onClick={event => {
        if (event.detail === 0) enterGroups();
        else openGroups();
      }}>
      <span className="session-move-icon" aria-hidden="true">→</span>
      <span>{labels.move}</span><span className="session-move-arrow" aria-hidden="true">{showSubmenu ? '▼' : '▶'}</span>
    </button>}
    <button id="delete-chat" className="session-menu-delete" type="button" role="menuitem" tabIndex={-1}
      disabled={disabled?.delete !== undefined} title={disabled?.delete} onClick={() => onAction('delete')}>
      <TrashIcon strokeWidth={2} aria-hidden="true" /><span>{labels.delete}</span>
    </button>
    {showSubmenu && <div className="session-group-menu" id={submenuId} role="group" aria-label={labels.move}
      onMouseEnter={openGroups} onMouseLeave={event => {
        if (!event.currentTarget.contains(document.activeElement)) leaveGroups();
      }} onFocus={clearTimer}>
      {groupId && <button type="button" role="menuitemradio" tabIndex={-1} aria-checked="false"
        className="session-group-option" data-group-id="" onClick={() => onMove('')}>{labels.none}</button>}
      {groups.map(group => <button type="button" role="menuitemradio" tabIndex={-1} key={group.id}
        className="session-group-option" data-group-id={group.id} aria-checked={group.id === groupId}
        onClick={() => onMove(group.id)}>
        <span className="session-group-color" aria-hidden="true" style={{ background: group.color }} />
        <span>{group.name}</span>
      </button>)}
    </div>}
  </div>, document.body);
}
