import { type FocusEvent, type KeyboardEvent, type SyntheticEvent, type RefObject, useEffect, useState } from 'react';

import { useLanguage } from '@/services/i18n';
import { relativeFile } from '../chat/file-links';
import { activeSuggestion, formatReference, type Reference } from './references';
import type { ComposerCommand } from './presets/preset-commands';
import './composer-suggestions.css';

type FileEntry = { name: string; directory: boolean };
type Suggestion = { key: string; label: string; detail?: string } &
  ({ command: ComposerCommand } | { insert: string; directory?: boolean });

const labels = {
  zh: { commands: '快捷命令', references: '引用', session: '会话', plugin: '插件', skill: '技能', directory: '文件夹', file: '文件',
    ongoing: '正在读取文件…', failed: '无法读取此文件夹' },
  en: { commands: 'Commands', references: 'References', session: 'Conversation', plugin: 'Plugin', skill: 'Skill', directory: 'Folder',
    file: 'File', ongoing: 'Loading files…', failed: 'Could not read this folder' },
};

export function useComposerSuggestions({ value, input, setValue, chooseCommand, workspace, references, commands, disabled }: {
  value: string;
  input: RefObject<HTMLTextAreaElement>;
  setValue(text: string): void;
  chooseCommand(command: ComposerCommand, remainingDraft: string): void;
  workspace?: string;
  references: readonly Reference[];
  commands: readonly ComposerCommand[];
  disabled?: boolean;
}) {
  const t = labels[useLanguage()];
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, dismiss] = useState<string>();
  const [picked, pick] = useState<{ source: string; index: number }>();
  const [listing, setListing] = useState<{ key: string; entries: FileEntry[] | null }>();
  const candidate = disabled || !focused ? undefined : activeSuggestion(value, caret);
  const source = candidate ? [candidate.kind, candidate.start, candidate.query].join(':') : '';
  const active = candidate && source !== dismissed ? candidate : undefined;
  const query = active?.query.toLocaleLowerCase() ?? '';
  const fileQuery = active?.kind === 'reference' ? active.query.replaceAll('\\', '/') : '';
  const boundary = fileQuery.lastIndexOf('/');
  const folder = boundary < 0 ? '' : fileQuery.slice(0, boundary);
  const canList = active?.kind === 'reference' && workspace && (boundary < 0 || relativeFile(workspace, folder, false) === folder);
  const listKey = canList ? workspace + '\0' + folder : '';
  useEffect(() => {
    if (!listKey || !workspace) return;
    let stale = false;
    void window.harness.files.list(workspace, folder).then(page => {
      if (!stale) setListing({ key: listKey, entries: page?.entries ?? null });
    }, () => { if (!stale) setListing({ key: listKey, entries: null }); });
    return () => { stale = true; };
  }, [folder, listKey, workspace]);

  const result: Suggestion[] = [];
  if (active?.kind === 'command') {
    for (const command of commands) {
      if (!command.name.toLocaleLowerCase().startsWith(query)) continue;
      result.push({ key: command.name, label: command.line, detail: command.label, command });
    }
  } else if (active?.kind === 'reference') {
    if (boundary < 0) {
      for (const ref of references) {
        if (!(ref.label + '\n' + ref.id).toLocaleLowerCase().includes(query)) continue;
        result.push({ key: ref.kind + ':' + ref.id, label: ref.label, detail: t[ref.kind], insert: formatReference(ref) });
        if (result.length >= 5) break;
      }
    }
    const fileMatch = fileQuery.slice(boundary + 1).toLocaleLowerCase();
    for (const entry of (listKey && listing?.key === listKey ? listing.entries : undefined) ?? []) {
      if (!entry.name.toLocaleLowerCase().includes(fileMatch) || /["\r\n]/u.test(entry.name)) continue;
      const path = folder ? folder + '/' + entry.name : entry.name;
      if (relativeFile(workspace, path, false) !== path) continue;
      const value = entry.directory ? path + '/' : path;
      const quoted = value.includes(' ') || value.includes('\t');
      const insert = quoted ? '@"' + value + (entry.directory ? '' : '"') : '@' + value;
      result.push({ key: 'file:' + path, label: entry.name, detail: entry.directory ? t.directory : t.file,
        insert, directory: entry.directory });
      if (result.length >= 12) break;
    }
  }

  const index = picked?.source === source ? Math.min(picked.index, result.length - 1) : 0;
  const selected = result[index];
  const pending = !!listKey && listing?.key !== listKey;
  const failed = !!listKey && listing?.key === listKey && listing.entries === null;
  const open = !!active && (result.length > 0 || pending || failed);
  useEffect(() => {
    if (open && index >= 0) document.getElementById('composer-suggestion-' + index)?.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  function accept(row: Suggestion) {
    if (!active) return;
    const tail = value.slice(active.end);
    if ('command' in row) {
      chooseCommand(row.command, tail.replace(/^[ \t]/u, ''));
      setCaret(0);
      pick(undefined);
      requestAnimationFrame(() => input.current?.setSelectionRange(0, 0));
      return;
    }

    const space = !row.directory && !/^\s/u.test(tail) ? ' ' : '';
    const next = value.slice(0, active.start) + row.insert + space + tail;
    const place = active.start + row.insert.length + space.length;
    setValue(next);
    setCaret(place);
    pick(undefined);
    dismiss(row.directory ? undefined : [active.kind, active.start, row.insert.slice(1)].join(':'));
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(place, place);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    if (event.key === 'Escape') dismiss(source);
    else if (result.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const offset = event.key === 'ArrowDown' ? 1 : result.length - 1;
      pick({ source, index: (index + offset) % result.length });
    } else if (selected && ((event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) ||
      (event.key === 'Tab' && !event.shiftKey))) accept(selected);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return {
    inputProps: {
      'aria-controls': open ? 'composer-suggestions' : undefined,
      'aria-activedescendant': open && selected ? 'composer-suggestion-' + index : undefined,
      'aria-autocomplete': 'list' as const,
      onFocus: (event: FocusEvent<HTMLTextAreaElement>) => {
        setCaret(event.currentTarget.selectionStart);
        dismiss(undefined);
        setFocused(true);
      },
      onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => setCaret(event.currentTarget.selectionStart),
      onBlur: () => setFocused(false),
    },
    updateCaret: (element: HTMLTextAreaElement) => {
      setCaret(element.selectionStart);
      if (element.ownerDocument.activeElement === element) setFocused(true);
      dismiss(undefined);
    },
    onKeyDown,
    menu: open && <div className="composer-suggestion-menu">
      <ul id="composer-suggestions" role="listbox" aria-label={active.kind === 'command' ? t.commands : t.references}>
        {result.map((row, i) => <li key={row.key} id={'composer-suggestion-' + i} role="option" aria-selected={i === index}
          onPointerDown={event => event.preventDefault()} onPointerMove={() => pick({ source, index: i })}
          onClick={() => accept(row)}><span>{row.label}</span>{row.detail && <small>{row.detail}</small>}</li>)}
      </ul>
      {pending && <small role="status">{t.ongoing}</small>}
      {failed && <small role="status">{t.failed}</small>}
    </div>,
  };
}
