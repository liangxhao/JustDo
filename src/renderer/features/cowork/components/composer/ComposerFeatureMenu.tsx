import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import { useOwnerDocument } from '@/shared/dom/ownerDocument';
import { useViewportMenuPosition } from '@/shared/hooks/useViewportMenuPosition';

export interface ComposerFeatureItem {
  id: string;
  label: string;
  description?: string;
  section?: string;
  icon: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  /** Presentation-only pending state; never grants availability or runs the action. */
  loading?: boolean;
  /** Presentation-only failure state; the existing action and disabled flags own retry. */
  error?: boolean;
  onSelect: () => void;
  children?: readonly ComposerFeatureItem[];
  secondary?: ComposerFeatureItem;
  statusOnly?: boolean;
  page?: {
    searchLabel?: string;
    emptyLabel?: string;
    filterItems?: (query: string) => readonly ComposerFeatureItem[];
  };
  backLabel?: string;
  role?: 'menuitem' | 'menuitemradio';
}

const hasPage = (item: ComposerFeatureItem) =>
  item.page !== undefined || Boolean(item.children?.length);

const findAction = (items: readonly ComposerFeatureItem[], id: string) => {
  const row = items.find(item => item.id === id || item.secondary?.id === id);
  return row?.id === id ? row : row?.secondary;
};

const menuActions = (items: readonly ComposerFeatureItem[]) =>
  items.flatMap(item =>
    !item.statusOnly && item.secondary ? [item, item.secondary] : item.statusOnly ? [] : [item],
  );

const popupClass =
  'z-50 flex w-96 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[18px] border border-border bg-surface shadow-elevated';
// Keep the scrolling content on its own opaque background for text rasterization.
const listClass = 'min-h-0 overflow-y-auto overscroll-contain bg-surface p-1 [scrollbar-width:thin]';
const rowClass = 'flex items-stretch gap-0.5';
const controlStateClass =
  'enabled:hover:bg-surface-raised focus:outline-none focus-visible:bg-primary-muted focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary aria-selected:bg-primary-muted disabled:opacity-40';
const actionClass = `flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[13px] leading-5 text-foreground data-[selected=true]:bg-primary-muted ${controlStateClass}`;
const secondaryClass = `grid w-7 shrink-0 place-items-center rounded-lg text-secondary enabled:hover:text-foreground ${controlStateClass}`;
const pageHeaderClass =
  'flex shrink-0 items-center gap-1.5 border-b border-border-subtle px-2 py-1 text-[13px] font-semibold text-foreground';
const statusClass = 'truncate px-2 py-1 text-xs leading-5 text-secondary';

function SectionLabel({ label, separated }: { label: string; separated: boolean }) {
  return (
    <div
      role="presentation"
      className={`mx-0.5 truncate px-1.5 pb-0.5 pt-1 text-[11px] font-semibold tracking-wide text-secondary ${separated ? 'mt-1 border-t border-border-subtle' : ''}`}
    >
      {label}
    </div>
  );
}

function RowContents({ item, descriptionId }: { item: ComposerFeatureItem; descriptionId: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden text-secondary [&_svg]:!h-4 [&_svg]:!w-4 [&_img]:!h-4 [&_img]:!w-4 [&_img]:object-contain"
      >
        {item.icon}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
        <span className="max-w-full shrink-0 truncate font-medium" title={item.label}>
          {item.label}
        </span>
        {item.description && (
          <span id={descriptionId} className="min-w-0 truncate text-xs text-secondary">
            {item.description}
          </span>
        )}
      </span>
      {item.selected && <CheckIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
      {hasPage(item) && <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-secondary" />}
    </>
  );
}

function revealRow(list: HTMLElement | null, row: HTMLElement | undefined | null) {
  if (!list || !row) return;
  const bounds = list.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
  else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
}

const renderMenu = (menu: ReactNode, ownerDocument: Document, viewport = true) =>
  viewport ? createPortal(menu, ownerDocument.body) : menu;

interface RootSearch {
  searchLabel: string;
  emptyLabel?: string;
  filterItems: (query: string) => readonly ComposerFeatureItem[];
}

/** Menu mechanics only; feature registration, draft state and execution belong to callers. */
export default function ComposerFeatureMenu({
  items,
  label,
  disabled = false,
  triggerIcon,
  backLabel,
  onOpen,
  onClose,
  rootSearch,
  viewportPlacement = false,
  preventTriggerPointerFocus = false,
}: {
  items: readonly ComposerFeatureItem[];
  label: string;
  disabled?: boolean;
  triggerIcon?: ReactNode;
  backLabel?: string;
  onOpen?: () => void;
  onClose?: () => void;
  rootSearch?: RootSearch;
  viewportPlacement?: boolean;
  preventTriggerPointerFocus?: boolean;
}) {
  const ownerDocument = useOwnerDocument();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const [path, setPath] = useState<string[]>([]);
  const [queries, setQueries] = useState<Record<string, string>>({});
  let parent: ComposerFeatureItem | undefined;
  const rootQuery = queries['[]'] ?? '';
  let entries = rootQuery.trim() && rootSearch ? rootSearch.filterItems(rootQuery) : items;
  let pageDepth = 0;
  for (const id of path) {
    const next = findAction(entries, id);
    if (!next || next.disabled || !hasPage(next)) break;
    parent = next;
    entries = next.children ?? [];
    pageDepth += 1;
  }
  const page = parent?.page;
  const currentPath = path.slice(0, pageDepth);
  const pageKey = JSON.stringify(currentPath);
  const query = queries[pageKey] ?? '';
  const searchPage = parent ? page : rootSearch;
  const visibleItems = page?.filterItems?.(query) ?? entries;
  const actions = menuActions(visibleItems);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<string | undefined>(undefined);
  const enterFromEnd = useRef(false);
  const itemsRef = useRef(actions);
  itemsRef.current = actions;
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;
  useViewportMenuPosition(
    viewportPlacement && open && !disabled && Boolean(items.length),
    trigger,
    popup,
    'up',
    'left',
    26,
    list,
  );
  useEffect(() => {
    if (!open || disabled) return;
    return closeCallback.current;
  }, [open, disabled]);
  useEffect(() => {
    if (open && path.length !== pageDepth) setPath(path.slice(0, pageDepth));
  }, [open, pageDepth, path]);

  const navigationKey = JSON.stringify([
    currentPath,
    actions.map(item => [item.id, Boolean(item.disabled)]),
  ]);
  useEffect(() => {
    if (disabled || !items.length) {
      setOpen(false);
      return;
    }
    if (!open) return;
    const enabled = itemsRef.current.filter(item => !item.disabled);
    const entry = enabled.find(item => item.id === returnFocus.current);
    returnFocus.current = undefined;
    const focused = ownerDocument.activeElement;
    if (
      entry ||
      (focused !== search.current && !enabled.some(item => buttons.current.get(item.id) === focused))
    ) {
      const preferred = entry ?? (enterFromEnd.current ? enabled[enabled.length - 1] : enabled[0]);
      const row = preferred && buttons.current.get(preferred.id);
      const target = (entry ? row : search.current ?? row) ?? back.current ?? trigger.current;
      target?.focus({ preventScroll: true });
      if (target === row) revealRow(list.current, row);
    }
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !popup.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    ownerDocument.addEventListener('pointerdown', dismiss);
    ownerDocument.addEventListener('keydown', escape);
    return () => {
      ownerDocument.removeEventListener('pointerdown', dismiss);
      ownerDocument.removeEventListener('keydown', escape);
    };
  }, [open, disabled, items.length, navigationKey, ownerDocument]);
  const goBack = () => {
    returnFocus.current = parent?.id;
    setPath(currentPath.slice(0, -1));
  };
  const navigate = (id: string, key: string) => {
    const enabled = actions.filter(item => !item.disabled);
    if (!enabled.length) return;
    const index = enabled.findIndex(item => item.id === id);
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? enabled.length - 1
          : (index + (key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
    const button = buttons.current.get(enabled[next].id);
    button?.focus({ preventScroll: true });
    revealRow(list.current, button);
  };
  const enter = (item: ComposerFeatureItem) => {
    enterFromEnd.current = false;
    setPath([...currentPath, item.id]);
  };
  const resetPath = () => {
    setPath([]);
    setQueries({});
  };
  if (!items.length) return null;
  return (
    <div
      ref={root}
      className="relative"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !popup.current?.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        disabled={disabled || !items.length}
        title={label}
        aria-label={label}
        aria-expanded={open && !disabled}
        aria-haspopup="menu"
        aria-controls={open && !disabled ? menuId : undefined}
        onPointerDown={event => {
          if (preventTriggerPointerFocus && event.button === 0) event.preventDefault();
        }}
        onClick={() => {
          if (!open) onOpen?.();
          enterFromEnd.current = false;
          resetPath();
          setOpen(!open);
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!open) onOpen?.();
            event.preventDefault();
            enterFromEnd.current = event.key === 'ArrowUp';
            resetPath();
            setOpen(true);
          }
        }}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-secondary transition-colors enabled:hover:bg-surface-raised enabled:hover:text-foreground aria-expanded:bg-primary-muted aria-expanded:text-primary disabled:opacity-40"
      >
        <span aria-hidden="true">{triggerIcon ?? <PlusIcon className="h-4 w-4" />}</span>
      </button>
      {open && !disabled && renderMenu(
        <div
          ref={popup}
          data-composer-popup="features"
          className={`${popupClass} ${viewportPlacement ? 'fixed' : 'absolute bottom-full left-0 mb-2 max-h-[min(360px,calc(100dvh-160px))]'}`}
        >
          {parent && (
            <div className={pageHeaderClass}>
              <button
                ref={back}
                type="button"
                title={parent.backLabel ?? backLabel ?? parent.label}
                aria-label={parent.backLabel ?? backLabel ?? parent.label}
                onClick={goBack}
                onKeyDown={event => {
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault();
                    goBack();
                  } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    navigate(
                      '',
                      event.key === 'ArrowUp'
                        ? 'End'
                        : event.key === 'ArrowDown'
                          ? 'Home'
                          : event.key,
                    );
                  }
                }}
                className={`${secondaryClass} h-7`}
              >
                <ChevronLeftIcon aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-0 truncate">{parent.label}</span>
            </div>
          )}
          {searchPage?.searchLabel && (
            <label className="mx-1.5 mt-1.5 flex shrink-0 items-center gap-2 rounded-lg border border-border bg-surface-raised px-2 text-secondary transition-colors focus-within:border-primary">
              <MagnifyingGlassIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <input
                ref={search}
                aria-label={searchPage.searchLabel}
                placeholder={searchPage.searchLabel}
                value={query}
                onChange={event => {
                  const value = event.currentTarget.value;
                  setQueries(current => ({ ...current, [pageKey]: value }));
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    navigate('', event.key === 'ArrowDown' ? 'Home' : 'End');
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    const first = actions.find(item => !item.disabled);
                    if (first) buttons.current.get(first.id)?.click();
                  }
                }}
                className="min-w-0 flex-1 bg-transparent py-1.5 text-[13px] leading-5 text-foreground outline-none placeholder:text-secondary"
              />
            </label>
          )}
          {!visibleItems.length && searchPage?.emptyLabel && (
            <div role="status" className={statusClass}>
              {searchPage.emptyLabel}
            </div>
          )}
          <div
            id={menuId}
            ref={list}
            role={actions.length ? 'menu' : undefined}
            aria-label={actions.length ? (parent?.label ?? label) : undefined}
            className={listClass}
          >
            {visibleItems.map((item, index) => (
              <Fragment key={item.id}>
                {item.section && item.section !== parent?.label &&
                  (index === 0 || item.section !== visibleItems[index - 1].section) && (
                    <SectionLabel label={item.section} separated={index > 0} />
                  )}
                {item.statusOnly ? (
                  <div role="status" className={statusClass}>
                    {item.label}
                  </div>
                ) : (
                  <div className={rowClass}>
                    <button
                      ref={element => {
                        if (element) buttons.current.set(item.id, element);
                        else buttons.current.delete(item.id);
                      }}
                      type="button"
                      role={item.role ?? 'menuitem'}
                      aria-checked={item.role === 'menuitemradio' ? !!item.selected : undefined}
                      aria-haspopup={hasPage(item) ? 'menu' : undefined}
                      aria-label={item.label}
                      aria-describedby={
                        item.description ? `${menuId}-${item.id}-description` : undefined
                      }
                      tabIndex={-1}
                      disabled={item.disabled}
                      data-selected={item.selected || undefined}
                      onClick={() => {
                        if (hasPage(item)) {
                          enter(item);
                          return;
                        }
                        setOpen(false);
                        trigger.current?.focus();
                        item.onSelect();
                      }}
                      onKeyDown={event => {
                        if (
                          event.key === 'ArrowRight' &&
                          item.secondary &&
                          !item.secondary.disabled
                        ) {
                          event.preventDefault();
                          enter(item.secondary);
                        } else if (event.key === 'ArrowRight' && hasPage(item)) {
                          event.preventDefault();
                          enter(item);
                        } else if (event.key === 'ArrowLeft' && parent) {
                          event.preventDefault();
                          goBack();
                        } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                          event.preventDefault();
                          navigate(item.id, event.key);
                        }
                      }}
                      className={actionClass}
                    >
                      <RowContents item={item} descriptionId={`${menuId}-${item.id}-description`} />
                    </button>
                    {item.secondary && (
                      <button
                        ref={element => {
                          if (element) buttons.current.set(item.secondary!.id, element);
                          else buttons.current.delete(item.secondary!.id);
                        }}
                        type="button"
                        role="menuitem"
                        aria-haspopup="menu"
                        aria-label={item.secondary.label}
                        title={item.secondary.label}
                        tabIndex={-1}
                        disabled={item.secondary.disabled}
                        onClick={() => enter(item.secondary!)}
                        onKeyDown={event => {
                          const action = item.secondary!;
                          if (event.key === 'ArrowRight') {
                            event.preventDefault();
                            enter(action);
                          } else if (event.key === 'ArrowLeft' && parent) {
                            event.preventDefault();
                            goBack();
                          } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                            event.preventDefault();
                            navigate(action.id, event.key);
                          }
                        }}
                        className={secondaryClass}
                      >
                        <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        </div>,
        ownerDocument,
        viewportPlacement,
      )}
    </div>
  );
}

/** Search keeps focus and the original text in the composer until a choice is made. */
export function useComposerInlineMenu({
  open,
  query,
  items,
  anchorRef,
  onDismiss,
  onOpen,
  onClose,
}: {
  open: boolean;
  query: string;
  items: readonly ComposerFeatureItem[];
  anchorRef: RefObject<HTMLTextAreaElement | null>;
  onDismiss: () => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const ownerDocument = useOwnerDocument();
  const popupId = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useViewportMenuPosition(open, anchorRef, root, 'up', 'left', 20, list);
  const callbacks = useRef({ onOpen, onClose });
  callbacks.current = { onOpen, onClose };
  const [navigation, setNavigation] = useState<{
    query: string;
    path: string[];
    active?: string;
  }>();
  useEffect(() => {
    if (!open) {
      setNavigation(undefined);
      return;
    }
    const current = callbacks.current;
    current.onOpen();
    return current.onClose;
  }, [open]);
  useEffect(() => setNavigation(undefined), [query]);

  let parent: ComposerFeatureItem | undefined;
  let entries = items;
  const path: string[] = [];
  const currentNavigation = navigation?.query === query ? navigation : undefined;
  for (const id of currentNavigation?.path ?? []) {
    const next = findAction(entries, id);
    if (!next || next.disabled || !hasPage(next)) break;
    parent = next;
    entries = next.children ?? [];
    path.push(id);
  }
  const pathDepth = path.length;
  useEffect(() => {
    if (currentNavigation && pathDepth !== currentNavigation.path.length) {
      setNavigation({ query, path: currentNavigation.path.slice(0, pathDepth) });
    }
  }, [currentNavigation, pathDepth, query]);
  const actions = menuActions(entries).filter(item => !item.disabled);
  const active = actions.find(item => item.id === currentNavigation?.active);
  const itemId = (item: ComposerFeatureItem) => `${popupId}-${item.id}`;
  const activeItemId = active ? itemId(active) : undefined;
  useEffect(() => {
    if (!activeItemId) return;
    revealRow(list.current, list.current?.ownerDocument.getElementById(activeItemId));
  }, [activeItemId]);

  const goBack = () => setNavigation({ query, path: path.slice(0, -1), active: parent?.id });
  const choose = (item: ComposerFeatureItem) => {
    if (item.disabled) return;
    if (hasPage(item)) {
      const first = menuActions(item.children ?? []).find(child => !child.disabled);
      setNavigation({ query, path: [...path, item.id], active: first?.id });
      return;
    }
    item.onSelect();
    onDismiss();
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (
      !open ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return false;
    if (event.key === 'Escape') onDismiss();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!actions.length) return false;
      const index = active ? actions.indexOf(active) : -1;
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % actions.length
          : index < 0
            ? actions.length - 1
            : (index - 1 + actions.length) % actions.length;
      setNavigation({ query, path, active: actions[next].id });
    } else if (event.key === 'ArrowRight' && active?.secondary && !active.secondary.disabled) {
      choose(active.secondary);
    } else if (event.key === 'ArrowLeft' && parent && active) {
      goBack();
    } else if (event.key === 'Tab' && !active) {
      onDismiss();
      return false;
    } else if ((event.key === 'Enter' || event.key === 'Tab') && active) choose(active);
    else return false;
    event.preventDefault();
    return true;
  };
  const renderAction = (item: ComposerFeatureItem, secondary = false) => (
    <button
      key={item.id}
      id={itemId(item)}
      type="button"
      role="option"
      tabIndex={-1}
      aria-label={item.label}
      aria-selected={item === active}
      aria-describedby={!secondary && item.description ? `${itemId(item)}-description` : undefined}
      title={secondary ? item.label : undefined}
      disabled={item.disabled}
      onClick={() => choose(item)}
      className={secondary ? secondaryClass : actionClass}
    >
      {secondary ? (
        <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
      ) : (
        <RowContents item={item} descriptionId={`${itemId(item)}-description`} />
      )}
    </button>
  );
  const menu = open ? renderMenu(
    <div
      ref={root}
      onPointerDown={event => event.preventDefault()}
      data-composer-popup="inline"
      className={`${popupClass} fixed`}
    >
      {parent && (
        <button
          type="button"
          tabIndex={-1}
          onClick={goBack}
          aria-label={i18nService.t('back')}
          className={pageHeaderClass}
        >
          <ChevronLeftIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-secondary" />
          <span className="min-w-0 truncate">{parent.label}</span>
        </button>
      )}
      <div
        id={popupId}
        ref={list}
        role="listbox"
        aria-label={parent?.label ?? i18nService.t('composerSearchCommands')}
        className={listClass}
      >
        {entries.map((item, index) => (
          <Fragment key={item.id}>
            {!parent && !item.statusOnly && item.section &&
              (index === 0 || item.section !== entries[index - 1].section) && (
                <SectionLabel label={item.section} separated={index > 0} />
              )}
            {item.statusOnly ? (
              <div role="status" className={statusClass}>
                {item.label}
              </div>
            ) : (
              <div role="presentation" className={rowClass}>
                {renderAction(item)}
                {item.secondary && renderAction(item.secondary, true)}
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {!entries.length && (
        <div role="status" className={statusClass}>
          {i18nService.t('composerCatalogNoMatches')}
        </div>
      )}
    </div>,
    ownerDocument,
  ) : null;
  return {
    menu,
    onKeyDown,
    popupId,
    activeItemId,
    contains: (target: EventTarget | null) =>
      Boolean(target && 'nodeType' in target && root.current?.contains(target as Node)),
  };
}
