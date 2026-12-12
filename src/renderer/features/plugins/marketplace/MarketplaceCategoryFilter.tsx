import './MarketplaceCategoryFilter.css';

import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import type { MarketplaceCategory } from '@shared/plugins/marketplace';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import SearchIcon from '@/shared/components/icons/SearchIcon';
import { isDomNode, useOwnerDocument } from '@/shared/dom/ownerDocument';

const SHORTCUT_LIMIT = 5;
const shortcutStyles =
  'inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export default function MarketplaceCategoryFilter({
  categories,
  selectedId,
  onSelect,
}: {
  categories: readonly MarketplaceCategory[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const ownerDocument = useOwnerDocument();
  const panelId = useId();
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // null closes the panel and releases the transient search text.
  const [search, setSearch] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const expanded = search !== null;
  const all = { id: '', name: i18nService.t('marketplaceAllCategories') };
  const selectedIndex = selectedId
    ? categories.findIndex(category => category.id === selectedId)
    : -1;
  const shortcuts = [all, ...categories.slice(0, SHORTCUT_LIMIT)];
  if (selectedIndex >= SHORTCUT_LIMIT) shortcuts.push(categories[selectedIndex]);
  const panelCategories = expanded ? [all, ...categories] : [];
  const term = search?.trim().toLocaleLowerCase();
  const options = term
    ? panelCategories.filter(category => category.name.toLocaleLowerCase().includes(term))
    : panelCategories;
  const activeOption = options[activeIndex];

  const select = (id: string) => {
    setSearch(null);
    onSelect(id);
  };

  useEffect(() => {
    if (!expanded) return;
    searchInput.current?.focus();
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (isDomNode(event.target) && !root.current?.contains(event.target)) setSearch(null);
    };
    ownerDocument.addEventListener('pointerdown', closeOnOutsideClick);
    return () => ownerDocument.removeEventListener('pointerdown', closeOnOutsideClick);
  }, [expanded, ownerDocument]);

  useEffect(() => {
    const scroller = list.current;
    const option = scroller?.children[activeIndex] as HTMLElement | undefined;
    if (!scroller || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    const scrollTop = scroller.scrollTop;
    const height = scroller.clientHeight;
    // Keep keyboard focus in the field and scroll only the category list.
    if (top < scrollTop) scroller.scrollTop = top;
    else if (bottom > scrollTop + height) scroller.scrollTop = bottom - height;
  }, [activeIndex, search]);

  const selectFromPanel = (id: string) => {
    moreButton.current?.focus();
    select(id);
  };

  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex(current => (current + direction + options.length) % options.length);
    } else if (event.key === 'Enter' && activeOption) {
      event.preventDefault();
      selectFromPanel(activeOption.id);
    }
  };

  return (
    <div
      ref={root}
      className="marketplace-category-filter min-w-0"
      onKeyDown={event => {
        if (!expanded || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        moreButton.current?.focus();
        setSearch(null);
      }}
      onBlur={event => {
        if (
          expanded &&
          isDomNode(event.relatedTarget) &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setSearch(null);
      }}
    >
      <div
        role="group"
        aria-label={i18nService.t('marketplaceCategories')}
        className="flex flex-wrap items-center gap-1"
      >
        {shortcuts.map(category => {
          const selected = category.id === selectedId;
          return (
            <button
              key={category.id}
              type="button"
              title={category.name}
              aria-pressed={selected}
              data-category-shortcut={category.id && !selected ? '' : undefined}
              onClick={() => select(category.id)}
              className={`${shortcutStyles} ${
                selected
                  ? 'bg-primary-muted font-medium text-foreground'
                  : 'border-transparent text-secondary hover:bg-surface-raised hover:text-foreground'
              }`}
            >
              {selected && (
                <CheckIcon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
              )}
              <span className="max-w-36 truncate">{category.name}</span>
            </button>
          );
        })}
        <button
          ref={moreButton}
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          data-compact-trigger={categories.length <= SHORTCUT_LIMIT && !expanded ? '' : undefined}
          onClick={() => {
            if (!expanded) setActiveIndex(selectedIndex + 1);
            setSearch(expanded ? null : '');
          }}
          className={`${shortcutStyles} border-transparent text-secondary hover:bg-surface-raised hover:text-foreground`}
        >
          {i18nService.t('marketplaceMoreCategories')}
          <ChevronDownIcon
            className={`h-3.5 w-3.5 shrink-0 ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {expanded && (
        <div
          id={panelId}
          className="mt-2 w-full max-w-sm rounded-xl border border-border bg-surface p-2 shadow-sm"
        >
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary" />
            <input
              ref={searchInput}
              type="search"
              role="combobox"
              aria-label={i18nService.t('marketplaceSearchCategories')}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={activeOption ? `${listId}-${activeIndex}` : undefined}
              placeholder={i18nService.t('marketplaceSearchCategories')}
              value={search}
              onChange={event => {
                setSearch(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleSearchKey}
              className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-2 text-sm text-foreground placeholder-secondary outline-none focus:border-primary"
            />
          </div>
          <ul
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label={i18nService.t('marketplaceCategories')}
            className="relative mt-1 max-h-[min(14rem,40vh)] overflow-y-auto overscroll-contain"
          >
            {options.map((category, index) => (
              <li
                key={category.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={category.id === selectedId}
                title={category.name}
                onMouseDown={event => event.preventDefault()}
                onClick={() => selectFromPanel(category.id)}
                className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-foreground aria-selected:font-medium ${
                  index === activeIndex ? 'bg-surface-raised' : 'hover:bg-surface-raised'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{category.name}</span>
                {category.id === selectedId && (
                  <CheckIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                )}
              </li>
            ))}
          </ul>
          {!options.length && (
            <p role="status" className="px-2 py-2 text-xs text-secondary">
              {i18nService.t('marketplaceCategorySearchEmpty')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
