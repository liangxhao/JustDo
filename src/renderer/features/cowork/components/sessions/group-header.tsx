import { ChevronRightIcon, FolderIcon } from '@heroicons/react/24/outline';
import {
  type CSSProperties, type DragEvent, type KeyboardEvent, useCallback, useId, useLayoutEffect, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';

import type { ChatGroup } from '@shared/protocol.js';
import { GroupColorOptions } from './group-dialog';
import { useLanguage } from '@/services/i18n';
import './group-header.css';

const labels = {
  zh: { rename: '重命名', color: '更改颜色', up: '上移', down: '下移', delete: '删除' },
  en: { rename: 'Rename', color: 'Change Color', up: 'Move Up', down: 'Move Down', delete: 'Delete' },
};

const margin = 8;

interface Props {
  group: ChatGroup;
  count: number;
  expanded: boolean;
  editable: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle(): void;
  onRename(name: string): void;
  onColor(color: string): void;
  onShift(delta: -1 | 1): void;
  onDelete(): void;
  onDragStart?(event: DragEvent): void;
}

export function GroupHeader({ group, count, expanded, editable, canMoveUp, canMoveDown, onToggle, onRename, onColor,
  onShift, onDelete, onDragStart }: Props) {
  const t = labels[useLanguage()];
  const colorId = useId();
  const header = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const colorButton = useRef<HTMLButtonElement>(null);
  const palette = useRef<HTMLDivElement>(null);
  const renameFinished = useRef(false);
  const focusPalette = useRef(false);
  const [anchor, setAnchor] = useState<{ x: number; y: number }>();
  const [showColors, setShowColors] = useState(false);
  const [draft, setDraft] = useState<string>();
  const renaming = editable && draft !== undefined;
  const draggingEnabled = editable && !renaming && !!onDragStart;
  const menuOpen = editable && !!anchor;

  const closeMenu = useCallback(() => {
    setAnchor(undefined);
    setShowColors(false);
    focusPalette.current = false;
  }, []);

  useLayoutEffect(() => {
    if (editable) return;
    closeMenu();
    setDraft(undefined);
  }, [editable, closeMenu]);

  useLayoutEffect(() => {
    if (!renaming) return;
    editor.current?.focus({ preventScroll: true });
    editor.current?.select();
  }, [renaming]);

  useLayoutEffect(() => {
    const node = menu.current;
    if (!node || !anchor || !menuOpen) return;
    const place = () => {
      const { width, height } = node.getBoundingClientRect();
      node.style.left = Math.max(margin, Math.min(anchor.x, window.innerWidth - width - margin)) + 'px';
      node.style.top = Math.max(margin, Math.min(anchor.y, window.innerHeight - height - margin)) + 'px';
      const bounds = [node.style.left, node.style.top, width, height].join(':');
      if (node.dataset.groupMenuBounds !== bounds) node.dataset.groupMenuBounds = bounds;
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) closeMenu();
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || !node.contains(event.target)) closeMenu();
    };
    place();
    node.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(node);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', closeMenu);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', closeMenu);
    };
  }, [anchor, menuOpen, closeMenu]);

  useLayoutEffect(() => {
    if (!showColors || !focusPalette.current) return;
    focusPalette.current = false;
    const current = palette.current;
    (current?.querySelector<HTMLInputElement>('input:checked') ?? current?.querySelector<HTMLInputElement>('input'))
      ?.focus({ preventScroll: true });
  }, [showColors]);

  function restoreFocus() {
    requestAnimationFrame(() => header.current?.focus({ preventScroll: true }));
  }

  function finishRename(value?: string, focusHeader = false) {
    if (renameFinished.current) return;
    renameFinished.current = true;
    const name = value?.trim();
    setDraft(undefined);
    if (editable && name && name !== group.name) onRename(name);
    if (focusHeader) restoreFocus();
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const { key, currentTarget, target } = event;
    if (key === 'Escape' || key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      restoreFocus();
      return;
    }
    if (key === 'ArrowRight' && target === colorButton.current) {
      event.preventDefault();
      if (showColors) {
        const options = palette.current;
        (options?.querySelector<HTMLInputElement>('input:checked') ?? options?.querySelector<HTMLInputElement>('input'))
          ?.focus({ preventScroll: true });
      } else {
        focusPalette.current = true;
        setShowColors(true);
      }
      return;
    }
    if (key === 'ArrowLeft' && target instanceof Node && palette.current?.contains(target)) {
      event.preventDefault();
      setShowColors(false);
      colorButton.current?.focus({ preventScroll: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    const items = [...currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled')];
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const selected = items.indexOf(document.activeElement as HTMLElement);
    const direction = key === 'ArrowDown' ? 1 : -1;
    const start = selected === -1 && direction < 0 ? 0 : selected;
    const index = key === 'Home' ? 0 : key === 'End' ? items.length - 1
      : (start + direction + items.length) % items.length;
    const next = items[index];
    next.focus({ preventScroll: true });
    const item = (next.closest('label') ?? next).getBoundingClientRect();
    const viewport = currentTarget.getBoundingClientRect();
    if (item.top < viewport.top) currentTarget.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) currentTarget.scrollTop += item.bottom - viewport.bottom;
  }

  function shift(delta: -1 | 1) {
    closeMenu();
    onShift(delta);
    restoreFocus();
  }

  const row = <>
    <i className="group-indicator" style={{ '--group-color': group.color } as CSSProperties}
      aria-hidden="true"><FolderIcon /></i>
    {renaming ? <input id="group-rename" className="group-rename-input" aria-label={t.rename}
      ref={editor} type="text" value={draft} maxLength={60} onChange={event => setDraft(event.target.value)}
      onBlur={() => finishRename(draft)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        event.stopPropagation();
        finishRename(event.key === 'Enter' ? draft : undefined, true);
      }} /> : <span className="group-name">{group.name}</span>}
    <small className="group-count">{count}</small>
    <ChevronRightIcon className="group-chevron" aria-hidden="true" />
  </>;

  return <div className="group-line session-group-line" data-group-header-id={group.id} draggable={draggingEnabled}
    onDragStart={draggingEnabled ? event => { closeMenu(); onDragStart?.(event); } : undefined}>
    {renaming ? <div className="session-group-header" data-expanded={expanded}>{row}</div> :
      <button type="button" className="session-group-header" ref={header} title={group.name}
        aria-expanded={expanded} data-expanded={expanded} data-draggable={draggingEnabled}
        onClick={onToggle} onContextMenu={event => {
          event.preventDefault();
          if (!editable) return;
          event.stopPropagation();
          setAnchor({ x: event.clientX, y: event.clientY });
          setShowColors(false);
        }} onKeyDown={event => {
          if (!editable || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor({ x: rect.left, y: rect.bottom });
          setShowColors(false);
        }}>{row}</button>}
    {menuOpen && createPortal(<div ref={menu} className="group-context-menu" role="menu"
      aria-label={group.name} onKeyDown={keyboard} onContextMenu={event => event.preventDefault()}>
      <button type="button" id="rename-group" tabIndex={-1} role="menuitem" onClick={() => {
        closeMenu();
        renameFinished.current = false;
        setDraft(group.name);
      }}>{t.rename}</button>
      <button type="button" id="change-group-color" tabIndex={-1} role="menuitem" ref={colorButton}
        aria-expanded={showColors} aria-controls={showColors ? colorId : undefined}
        onClick={event => {
          focusPalette.current = event.detail === 0 && !showColors;
          setShowColors(!showColors);
        }}>{t.color}</button>
      {showColors && <div ref={palette} id={colorId} className="group-menu-colors" onClick={event => {
        if (!(event.target instanceof HTMLInputElement) || event.target.value !== group.color.toLowerCase()) return;
        closeMenu();
        restoreFocus();
      }}>
        <GroupColorOptions color={group.color} label={t.color} select={color => {
          closeMenu();
          onColor(color);
          restoreFocus();
        }} />
      </div>}
      {canMoveUp && <button type="button" id="move-group-up" tabIndex={-1} role="menuitem" onClick={() => shift(-1)}>{t.up}</button>}
      {canMoveDown && <button type="button" id="move-group-down" tabIndex={-1} role="menuitem" onClick={() => shift(1)}>{t.down}</button>}
      <button type="button" id="delete-group" className="group-menu-delete" tabIndex={-1} role="menuitem"
        onClick={() => { closeMenu(); onDelete(); }}>{t.delete}</button>
    </div>, document.body)}
  </div>;
}
