import { ArrowRightIcon, ClockIcon, GlobeAltIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import {
  browserAddressQueryLimit, browserSearchPresets, type BrowserAddressSuggestion, resolveBrowserInput,
} from '@shared/browser/browser.js';
import { localHtmlAddress, workspaceBrowserAddress } from '@shared/browser/local-html.js';
import { i18nService } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';

const labels = {
  zh: {
    placeholder: '输入网址', search: '输入网址或搜索', go: '访问', invalid: '请输入有效的网址或本地 HTML 文件路径。',
    chooseSearch: '选择搜索引擎', searchSaveError: '无法保存搜索引擎，请重试。', history: '历史记录建议',
    menu: '地址栏菜单', cut: '剪切', copy: '复制', paste: '粘贴', 'paste-go': '粘贴并访问', all: '全选',
    clipboardError: '无法访问剪贴板。',
  },
  en: {
    placeholder: 'Enter a web address', search: 'Enter a web address or search', go: 'Go', invalid: 'Enter a web address or the path to a local HTML file.',
    chooseSearch: 'Choose a search engine', searchSaveError: 'Could not save the search engine. Try again.', history: 'History suggestions',
    menu: 'Address bar menu', cut: 'Cut', copy: 'Copy', paste: 'Paste', 'paste-go': 'Paste and go', all: 'Select all',
    clipboardError: 'Could not access the clipboard.',
  },
};

type AddressAction = 'cut' | 'copy' | 'paste' | 'paste-go' | 'all';
type AddressMenu = { x: number; y: number; value: string; start: number; end: number };
const menuActions: AddressAction[] = ['cut', 'copy', 'paste', 'paste-go', 'all'];

export function AddressBar({ onOpen, url, suggestionsRoot, active = true }: {
  onOpen(url: string): void | Promise<boolean | void>;
  url?: string;
  suggestionsRoot?: HTMLDivElement | null;
  active?: boolean;
}) {
  const lang = i18nService.getLanguage();
  const t = labels[lang];
  const showToast = useToast();
  const { browserSearchTemplate } = usePreferences();
  const inToolbar = url !== undefined;
  const searchEnabled = browserSearchTemplate !== '';
  const placeholder = searchEnabled ? t.search : t.placeholder;
  const [draft, edit] = useState<string>();
  const [query, setQuery] = useState<string>();
  const [error, setError] = useState<'address' | 'save'>();
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState(false);
  const [lookup, setLookup] = useState<string>();
  const [results, setResults] = useState<{ query: string; entries: BrowserAddressSuggestion[] }>();
  const [selected, setSelected] = useState(-1);
  const [menu, setMenu] = useState<AddressMenu>();
  const field = useRef<HTMLInputElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const savingSearch = useRef(false);
  const composing = useRef(false);
  const editRevision = useRef(0);
  const suggestionsId = useId();
  const id = inToolbar ? 'browser' : 'launch';
  const value = draft ?? url ?? '';
  const compact = !focused && !menu && draft === undefined && url ? (localHtmlAddress(url) || workspaceBrowserAddress(url)
    ? decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '')
    : URL.parse(url)?.host.replace(/^www\./i, '')) : undefined;
  const entries = suggestionsRoot && focused && lookup && lookup === results?.query ? results.entries : [];
  const selectedEntry = entries[selected];

  useLayoutEffect(() => {
    editRevision.current++;
    edit(undefined);
    setQuery(undefined);
    setError(undefined);
    setLookup(undefined);
    setResults(undefined);
    setMenu(undefined);
  }, [url]);

  useLayoutEffect(() => {
    if (active) return;
    setMenu(undefined);
    setLookup(undefined);
  }, [active]);

  useLayoutEffect(() => {
    if (focused) field.current?.select();
  }, [focused]);

  useLayoutEffect(() => {
    if (menu) menuElement.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  }, [menu]);

  useEffect(() => {
    if (!lookup) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void window.harness.browser.suggestAddress(lookup).then(entries => {
        if (current) setResults({ query: lookup, entries });
      }).catch(() => {});
    }, 160);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [lookup]);

  useLayoutEffect(() => {
    const input = field.current;
    if (!suggestionsRoot || !entries.length || !input) return;
    const form = input.form;
    const toolbar = form?.closest('.web-toolbar');
    const align = () => {
      const left = input.getBoundingClientRect().left - suggestionsRoot.getBoundingClientRect().left;
      suggestionsRoot.style.setProperty('--browser-suggestions-offset', Math.min(140, Math.max(8, left)) + 'px');
    };
    align();
    const resize = new ResizeObserver(align);
    resize.observe(input);
    resize.observe(suggestionsRoot);
    toolbar?.addEventListener('scroll', align, { passive: true });
    return () => {
      resize.disconnect();
      toolbar?.removeEventListener('scroll', align);
    };
  }, [entries.length, suggestionsRoot]);

  useLayoutEffect(() => {
    if (selectedEntry) document.getElementById(suggestionsId + '-' + selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected, selectedEntry, suggestionsId]);

  function suggest(text: string) {
    setSelected(-1);
    const next = text.trim();
    setLookup(suggestionsRoot && next.length <= browserAddressQueryLimit ? next || undefined : undefined);
  }

  function reset() {
    editRevision.current++;
    edit(undefined);
    setQuery(undefined);
    setError(undefined);
    setLookup(undefined);
    setResults(undefined);
  }

  function editAddress(text: string) {
    editRevision.current++;
    edit(text);
    setQuery(undefined);
    setError(undefined);
    if (!composing.current && field.current === document.activeElement) suggest(text);
  }

  function openAddress(address: string) {
    reset();
    if (inToolbar) field.current?.blur();
    const revision = editRevision.current;
    const missing = () => {
      if (editRevision.current !== revision || !field.current?.isConnected) return;
      edit(address);
      setError('address');
    };
    void onOpen(address)?.then(opened => { if (opened === false) missing(); }, missing);
  }

  function submit(text = value) {
    if (savingSearch.current || composing.current) return;
    const target = resolveBrowserInput(text, browserSearchTemplate);
    setError(target ? undefined : 'address');
    setQuery(target && 'query' in target ? target.query : undefined);
    setLookup(undefined);
    if (target && 'url' in target) openAddress(target.url);
  }

  async function chooseSearch(template: string, button: HTMLButtonElement) {
    if (!query || savingSearch.current) return;
    const target = resolveBrowserInput(query, template);
    if (!target || !('url' in target)) return;
    savingSearch.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await savePreferences({ browserSearchTemplate: template });
      if (button.checkVisibility()) openAddress(target.url);
    } catch {
      setError('save');
    } finally {
      savingSearch.current = false;
      setSaving(false);
    }
  }

  function openMenu(x: number, y: number) {
    const input = field.current;
    if (!inToolbar || !input || savingSearch.current) return;
    const editing = document.activeElement === input;
    setLookup(undefined);
    setMenu({ x, y, value, start: editing ? input.selectionStart ?? 0 : 0,
      end: editing ? input.selectionEnd ?? value.length : value.length });
  }

  function restoreSelection(selection: AddressMenu) {
    const input = field.current;
    if (!input) return;
    flushSync(() => {
      setMenu(undefined);
      input.focus({ preventScroll: true });
    });
    input.setSelectionRange(selection.start, selection.end);
    return input;
  }

  async function perform(action: AddressAction, selection: AddressMenu) {
    const input = restoreSelection(selection);
    if (!input) return;
    const { start, end } = selection;
    if (action === 'all') {
      input.select();
      return;
    }
    const revision = editRevision.current;
    const current = () => editRevision.current === revision && input.isConnected && document.activeElement === input &&
      input.value === selection.value && input.selectionStart === start && input.selectionEnd === end;
    let replacement = '';
    try {
      if (action === 'copy' || action === 'cut') await navigator.clipboard.writeText(selection.value.slice(start, end));
      else replacement = await window.harness.browser.readAddressClipboard();
    } catch {
      if (current()) showToast(t.clipboardError, 'error');
      return;
    }
    if (!current() || action === 'copy' || (action !== 'cut' && !replacement)) return;
    if (action === 'paste-go') {
      submit(replacement);
      return;
    }
    if (!document.execCommand(replacement ? 'insertText' : 'delete', false, replacement)) {
      flushSync(() => editAddress(selection.value.slice(0, start) + replacement + selection.value.slice(end)));
      input.setSelectionRange(start + replacement.length, start + replacement.length);
    }
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>, selection: AddressMenu) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      restoreSelection(selection);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  return <div className="web-location"
    onBlur={event => {
      if (inToolbar && !menu && !savingSearch.current && !event.currentTarget.contains(event.relatedTarget)) {
        editRevision.current++;
        setQuery(undefined);
        setError(undefined);
      }
    }}>
    <form className="web-address" data-compact={!!compact}
      onSubmit={event => { event.preventDefault(); if (!composing.current) submit(); }}>
      {inToolbar ? <GlobeAltIcon /> : <MagnifyingGlassIcon />}
      <input id={id + '-url'} ref={field} type="text" inputMode={searchEnabled ? 'search' : 'url'}
        spellCheck={false} autoComplete="off" autoCapitalize="off" value={compact ?? value} title={value || undefined}
        aria-label={placeholder} placeholder={placeholder} aria-invalid={error === 'address'} readOnly={saving}
        role={inToolbar ? 'combobox' : undefined} aria-autocomplete={inToolbar ? 'list' : undefined}
        aria-expanded={inToolbar ? !!entries.length : undefined} aria-controls={entries.length ? suggestionsId : undefined}
        aria-activedescendant={selectedEntry ? suggestionsId + '-' + selected : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); setLookup(undefined); composing.current = false; }}
        onChange={event => editAddress(event.target.value)}
        onCompositionStart={() => { composing.current = true; setLookup(undefined); }}
        onCompositionEnd={event => {
          composing.current = false;
          if (event.currentTarget === document.activeElement) suggest(event.currentTarget.value);
        }}
        onMouseDown={event => {
          if (inToolbar && (event.button === 2 || (event.button === 0 && document.activeElement !== event.currentTarget))) {
            event.preventDefault();
            if (event.button === 0) event.currentTarget.focus();
          }
        }}
        onContextMenu={inToolbar ? event => {
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          openMenu(event.clientX || bounds.left, event.clientY || bounds.bottom);
        } : undefined}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing) {
            // Chromium consumes the composition key. A renderer-dispatched composing Enter must not submit either.
            if (!composing.current && event.key === 'Enter') event.preventDefault();
            return;
          }
          if (inToolbar && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
            event.preventDefault();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            openMenu(left, bottom);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            reset();
            if (inToolbar) event.currentTarget.blur();
          } else if (entries.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            setSelected(index => ((index === -1 && direction < 0 ? 0 : index) + direction + entries.length) % entries.length);
          } else if (event.key === 'Enter' && selectedEntry) {
            event.preventDefault();
            openAddress(selectedEntry.url);
          }
        }} />
      <button id={id + '-go'} disabled={saving || !value.trim()} aria-label={t.go} title={t.go}><ArrowRightIcon /></button>
    </form>
    {query && <div id={id + '-search-choices'} className="web-search-choices" role="group" aria-label={t.chooseSearch}>
      <span role="status">{t.chooseSearch}</span>
      {browserSearchPresets.map(preset => <button type="button" key={preset.id} data-search-provider={preset.id} disabled={saving}
        onClick={event => void chooseSearch(preset.template, event.currentTarget)}>{preset.name[lang]}</button>)}
    </div>}
    {error && <p role="alert">{error === 'address' ? t.invalid : t.searchSaveError}</p>}
    {!!entries.length && suggestionsRoot && createPortal(
      <ul id={suggestionsId} role="listbox" aria-label={t.history} className="browser-address-suggestions"
        onMouseDown={event => event.preventDefault()}>
        {entries.map((entry, index) => <li key={entry.url} id={suggestionsId + '-' + index} role="option"
          aria-selected={index === selected} title={entry.title + ' — ' + entry.url} onClick={() => openAddress(entry.url)}>
          <ClockIcon aria-hidden="true" /><strong>{entry.title}</strong><span>{entry.url}</span>
        </li>)}
      </ul>, suggestionsRoot)}
    {menu && createPortal(<>
      <button type="button" className="browser-address-dismiss" tabIndex={-1} aria-hidden="true"
        onMouseDown={event => event.preventDefault()}
        onClick={() => restoreSelection(menu)} onContextMenu={event => { event.preventDefault(); restoreSelection(menu); }} />
      <div ref={menuElement} className="browser-address-menu" role="menu" aria-label={t.menu}
        style={{ left: Math.max(8, Math.min(menu.x, innerWidth - 224)), top: Math.max(8, Math.min(menu.y, innerHeight - 190)) }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined); }}
        onContextMenu={event => event.preventDefault()} onKeyDown={event => onMenuKey(event, menu)}>
        {menuActions.map(action => <button type="button" role="menuitem" key={action} data-address-action={action}
          disabled={(action === 'cut' || action === 'copy') ? menu.start === menu.end : action === 'all' && !menu.value}
          onClick={() => void perform(action, menu)}>{t[action]}</button>)}
      </div>
    </>, document.body)}
  </div>;
}
