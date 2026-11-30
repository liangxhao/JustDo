import { ClockIcon } from '@heroicons/react/24/outline';
import {
  BROWSER_HISTORY_ADDRESS_SUGGESTIONS,
  type BrowserHistoryEntry,
} from '@shared/browser/browser';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import { i18nService } from '@/services/i18n';
import { useOwnerDocument, useOwnerWindow } from '@/shared/dom/ownerDocument';

import BrowserContextMenu from './BrowserContextMenu';

type AddressAction = 'cut' | 'copy' | 'paste' | 'paste-and-go' | 'select-all';

type AddressMenu = {
  x: number;
  y: number;
  view: object;
  address: string;
  start: number;
  end: number;
};

type SuggestionDraft = { view: object; address: string };
const HISTORY_LOOKUP_DELAY_MS = 160;

export default function BrowserAddressBar({
  inputRef,
  suggestionsRootRef,
  suggestionsEnabled,
  address,
  compactAddress,
  view,
  onEdit,
  onCancel,
  onSubmit,
  onClipboardError,
}: {
  inputRef: React.RefObject<HTMLInputElement>;
  suggestionsRootRef: React.RefObject<HTMLDivElement>;
  suggestionsEnabled: boolean;
  address: string;
  compactAddress: string | null;
  view: object;
  onEdit: (value: string) => void;
  onCancel: () => void;
  onSubmit: (value: string) => void;
  onClipboardError: () => void;
}) {
  const ownerDocument = useOwnerDocument();
  const ownerWindow = useOwnerWindow();
  const [focused, setFocused] = useState(false);
  const [menu, setMenu] = useState<AddressMenu | null>(null);
  const [draft, setDraft] = useState<SuggestionDraft | null>(null);
  const [history, setHistory] = useState<{
    draft: SuggestionDraft;
    entries: BrowserHistoryEntry[];
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const suggestionsListRef = useRef<HTMLUListElement>(null);
  const isComposing = useRef(false);
  const editSequence = useRef(0);
  const listboxId = useId();
  const activeMenu = menu?.view === view && menu.address === address ? menu : null;
  const showCompact = !focused && !activeMenu && compactAddress !== null;
  const lookup =
    suggestionsEnabled && focused && draft?.view === view && draft.address === address
      ? draft
      : null;
  const suggestionsRoot = suggestionsRootRef.current;
  const entries = lookup && history?.draft === lookup && suggestionsRoot ? history.entries : [];
  const showSuggestions = entries.length > 0;
  const activeEntry = entries[activeIndex];

  useLayoutEffect(() => {
    // Apply the selection once the compact domain has been replaced by the full address.
    if (focused) inputRef.current?.select();
  }, [focused, inputRef]);

  useLayoutEffect(() => {
    editSequence.current++;
    setMenu(null);
  }, [view, address]);

  useLayoutEffect(() => {
    setDraft(null);
  }, [view, suggestionsEnabled]);

  useEffect(() => {
    const query = lookup?.address.trim();
    if (!lookup || !query) return;
    let current = true;
    const timer = ownerWindow.setTimeout(() => {
      void window.electron.browser
        .listHistory(query, BROWSER_HISTORY_ADDRESS_SUGGESTIONS)
        .then(result => {
          if (current && result.success && result.entries) {
            setHistory({ draft: lookup, entries: result.entries });
          }
        })
        .catch(() => undefined);
    }, HISTORY_LOOKUP_DELAY_MS);
    return () => {
      current = false;
      ownerWindow.clearTimeout(timer);
    };
  }, [lookup, ownerWindow]);

  useLayoutEffect(() => {
    if (activeEntry)
      ownerDocument
        .getElementById(`${listboxId}-${activeIndex}`)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeEntry, activeIndex, listboxId, ownerDocument]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const list = suggestionsListRef.current;
    if (!showSuggestions || !input || !list || !suggestionsRoot) return;
    const alignList = () => {
      const left = input.getBoundingClientRect().left - suggestionsRoot.getBoundingClientRect().left;
      list.style.left = `${Math.max(0, left)}px`;
    };
    alignList();
    const toolbar = input.form;
    toolbar?.addEventListener('scroll', alignList, { passive: true });
    const observer = ownerWindow.ResizeObserver ? new ownerWindow.ResizeObserver(alignList) : null;
    observer?.observe(input);
    observer?.observe(suggestionsRoot);
    return () => {
      toolbar?.removeEventListener('scroll', alignList);
      observer?.disconnect();
    };
  }, [inputRef, ownerWindow, showSuggestions, suggestionsRoot]);

  const suggest = (value: string) => {
    setActiveIndex(-1);
    setDraft({ view, address: value });
  };

  const editAddress = (value: string) => {
    editSequence.current++;
    onEdit(value);
    if (!isComposing.current) suggest(value);
  };

  const openMenu = (input: HTMLInputElement, x: number, y: number) => {
    const editing = ownerDocument.activeElement === input;
    editSequence.current++;
    setDraft(null);
    setMenu({
      x,
      y,
      view,
      address,
      start: editing ? (input.selectionStart ?? 0) : 0,
      end: editing ? (input.selectionEnd ?? address.length) : address.length,
    });
  };

  const dismissMenu = (selection: AddressMenu) => {
    const input = inputRef.current;
    if (!input) return null;
    flushSync(() => {
      setMenu(null);
      input.focus();
    });
    input.setSelectionRange(selection.start, selection.end);
    return input;
  };

  const runAction = async (action: AddressAction, selection: AddressMenu) => {
    const revision = editSequence.current;
    const input = dismissMenu(selection);
    if (!input) return;
    const { start, end } = selection;
    if (action === 'select-all') {
      input.select();
      return;
    }
    const isCurrent = () =>
      revision === editSequence.current &&
      inputRef.current === input &&
      ownerDocument.activeElement === input &&
      input.value === selection.address &&
      input.selectionStart === start &&
      input.selectionEnd === end;
    let replacement = '';
    try {
      if (action === 'copy' || action === 'cut') {
        await ownerWindow.navigator.clipboard.writeText(selection.address.slice(start, end));
      } else {
        replacement = (await ownerWindow.navigator.clipboard.readText()).replace(/[\r\n]/gu, '');
        if (!replacement) return;
      }
    } catch {
      if (isCurrent()) onClipboardError();
      return;
    }
    if (action === 'copy' || !isCurrent()) return;
    if (action === 'paste-and-go') {
      if (replacement.trim()) onSubmit(replacement);
      return;
    }
    flushSync(() => {
      // Use Chromium's editing command so the change emits input and can be undone.
      if (ownerDocument.execCommand?.(replacement ? 'insertText' : 'delete', false, replacement)) {
        return;
      }
      input.value = selection.address.slice(0, start) + replacement + selection.address.slice(end);
      const caret = start + replacement.length;
      input.setSelectionRange(caret, caret);
      editAddress(input.value);
    });
  };

  const hasSelection = !!activeMenu && activeMenu.start !== activeMenu.end;
  return (
    <>
      <input
        ref={inputRef}
        value={showCompact ? compactAddress : address}
        onChange={event => editAddress(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setDraft(null);
          isComposing.current = false;
        }}
        onCompositionStart={() => {
          isComposing.current = true;
          setDraft(null);
        }}
        onCompositionEnd={event => {
          isComposing.current = false;
          if (ownerDocument.activeElement === event.currentTarget)
            suggest(event.currentTarget.value);
        }}
        onMouseDown={event => {
          if (event.button === 2) {
            // Keep an existing selection intact on right-click.
            event.preventDefault();
          } else if (event.button === 0 && event.currentTarget !== ownerDocument.activeElement) {
            event.preventDefault();
            event.currentTarget.focus();
          }
        }}
        onContextMenu={event => {
          event.preventDefault();
          event.stopPropagation();
          openMenu(event.currentTarget, event.clientX, event.clientY);
        }}
        onKeyDown={event => {
          if (isComposing.current || event.nativeEvent.isComposing) return;
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            openMenu(event.currentTarget, left, bottom);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
            event.currentTarget.blur();
          } else if (entries.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            setActiveIndex(index => {
              const current = index === -1 && direction === -1 ? 0 : index;
              return (current + direction + entries.length) % entries.length;
            });
          } else if (event.key === 'Enter' && activeEntry) {
            event.preventDefault();
            onSubmit(activeEntry.url);
          }
        }}
        className={`h-7 min-w-28 flex-1 rounded-full border border-transparent bg-surface-raised px-3 text-xs text-foreground outline-none transition-colors hover:border-border focus:border-primary ${showCompact ? 'truncate text-center' : 'text-left'}`}
        title={address || undefined}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        role="combobox"
        aria-label={i18nService.t('browserPanelAddress')}
        aria-autocomplete="list"
        aria-expanded={showSuggestions}
        aria-controls={showSuggestions ? listboxId : undefined}
        aria-activedescendant={activeEntry ? `${listboxId}-${activeIndex}` : undefined}
        placeholder={i18nService.t('browserPanelAddressPlaceholder')}
      />
      {suggestionsRoot &&
        showSuggestions &&
        createPortal(
          <ul
            ref={suggestionsListRef}
            id={listboxId}
            role="listbox"
            aria-label={i18nService.t('browserAddressHistorySuggestions')}
            className="absolute left-2 right-2 top-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface p-1 text-xs text-foreground shadow-popover"
            onMouseDown={event => event.preventDefault()}
          >
            {entries.map(({ title, url }, index) => (
              <li
                key={url}
                id={`${listboxId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                title={title ? `${title} — ${url}` : url}
                className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-raised aria-selected:bg-primary/10"
                onClick={() => onSubmit(url)}
              >
                <ClockIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
                {title && <span className="max-w-[45%] shrink-0 truncate font-medium">{title}</span>}
                <span className={`min-w-0 truncate ${title ? 'text-secondary' : ''}`}>{url}</span>
              </li>
            ))}
          </ul>,
          suggestionsRoot,
        )}
      {activeMenu && (
        <BrowserContextMenu<AddressAction>
          x={activeMenu.x}
          y={activeMenu.y}
          label={i18nService.t('browserAddressMenuLabel')}
          height={216}
          restoreTriggerFocus={false}
          groups={[
            [
              { action: 'cut', label: i18nService.t('contextMenuCut'), disabled: !hasSelection },
              { action: 'copy', label: i18nService.t('contextMenuCopy'), disabled: !hasSelection },
              { action: 'paste', label: i18nService.t('contextMenuPaste') },
              { action: 'paste-and-go', label: i18nService.t('browserAddressPasteAndGo') },
            ],
            [
              {
                action: 'select-all',
                label: i18nService.t('contextMenuSelectAll'),
                disabled: !address,
              },
            ],
          ]}
          onAction={action => void runAction(action, activeMenu)}
          onDismiss={() => dismissMenu(activeMenu)}
        />
      )}
    </>
  );
}
