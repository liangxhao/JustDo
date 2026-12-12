import './MemoryLibraryView.css';

import {
  ArrowPathIcon,
  BookOpenIcon,
  DocumentTextIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import {
  MemoryLibrary,
  type MemoryLibraryBrowse,
  type MemoryLibraryDetail,
  type MemoryLibraryEntry,
  type MemoryLibraryFailureStatus as LibraryError,
  type MemoryLibraryResult,
  MemoryLibraryStatus,
} from '@shared/openclaw/memoryLibrary';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

interface MemoryLibraryViewProps {
  agentId: string;
  library: MemoryLibrary;
  refresh: number;
}

interface EntryPage {
  offset?: number;
  recordHash?: string;
}

interface ListPosition {
  offset: number;
  previousOffsets: number[];
}

interface ListPage extends ListPosition {
  scope?: string;
  snapshot?: string;
}

const firstListPage: ListPosition = { offset: 0, previousOffsets: [] };
const knowledgeQueryLimit = 500;

const bodyTags = [
  'p',
  'br',
  'strong',
  'em',
  's',
  'del',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
];

let libraryMarkdown: MarkdownIt | undefined;

function renderLibraryMarkdown(body: string): string {
  if (!body) return '';
  if (!libraryMarkdown) {
    const parser = new MarkdownIt({ html: true, breaks: true });
    const discard = () => '';
    for (const rule of ['link_open', 'link_close', 'image']) {
      parser.renderer.rules[rule] = discard;
    }
    libraryMarkdown = parser;
  }
  // Parse authored HTML in inert content so its resources cannot load.
  const template = document.createElement('template');
  template.innerHTML = libraryMarkdown.render(body);
  const safeBody = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: bodyTags,
    ALLOWED_ATTR: [],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  template.content.replaceChildren(safeBody);
  return template.innerHTML;
}

function LibraryBody({ body }: { body: string }) {
  const html = useMemo(() => renderLibraryMarkdown(body), [body]);
  return html ? (
    <div className="memory-library-body" dangerouslySetInnerHTML={{ __html: html }} />
  ) : null;
}

const kindLabels: ReadonlyMap<string, string> = new Map([
  ['claim', 'memoryLibraryKindClaim'],
  ['decision', 'memoryLibraryKindDecision'],
  ['commitment', 'memoryLibraryKindCommitment'],
  ['page', 'memoryLibraryKindPage'],
  ['relationship', 'memoryLibraryKindRelationship'],
  ['entity', 'memoryLibraryKindEntity'],
  ['concept', 'memoryLibraryKindConcept'],
  ['source', 'memoryLibraryKindSource'],
  ['reference', 'memoryLibraryKindReference'],
  ['synthesis', 'memoryLibraryKindSynthesis'],
  ['report', 'memoryLibraryKindReport'],
]);

const lifecycleLabels: ReadonlyMap<string, string> = new Map([
  ['active', 'memoryLibraryLifecycleActive'],
  ['superseded', 'memoryLibraryLifecycleSuperseded'],
  ['withdrawn', 'memoryLibraryLifecycleWithdrawn'],
  ['expired', 'memoryLibraryLifecycleExpired'],
  ['merged', 'memoryLibraryLifecycleMerged'],
  ['invalid', 'memoryLibraryLifecycleInvalid'],
]);

function localize(value: string, labels: ReadonlyMap<string, string>): string {
  const key = labels.get(value);
  return key ? i18nService.t(key) : value;
}

function formatDate(formatter: Intl.DateTimeFormat, value?: string): string | undefined {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? formatter.format(timestamp) : undefined;
}

function getErrorLabel(status: LibraryError, library: MemoryLibrary, detail = false): string {
  switch (status) {
    case MemoryLibraryStatus.Offline:
      return 'memoryLibraryOffline';
    case MemoryLibraryStatus.Unavailable:
      return library === MemoryLibrary.Knowledge
        ? 'memoryKnowledgeUnavailable'
        : 'memoryWikiUnavailable';
    case MemoryLibraryStatus.Changed:
      return 'memoryLibraryChanged';
    case MemoryLibraryStatus.Missing:
      return 'memoryLibraryEntryMissing';
    case MemoryLibraryStatus.Failed:
      return detail ? 'memoryLibraryReadFailed' : 'memoryLibraryBrowseFailed';
  }
}

function shouldClearLibrary(status: LibraryError): boolean {
  return (
    status === MemoryLibraryStatus.Offline ||
    status === MemoryLibraryStatus.Unavailable ||
    status === MemoryLibraryStatus.Changed
  );
}

function EntryMetadata({
  entry,
  formatter,
}: {
  entry: MemoryLibraryEntry;
  formatter: Intl.DateTimeFormat;
}) {
  const date = formatDate(formatter, entry.updatedAt);
  return (
    <span className="block text-xs text-secondary">
      {localize(entry.kind, kindLabels)}
      {date && ` · ${date}`}
    </span>
  );
}

export function MemoryLibraryView({ agentId, library, refresh }: MemoryLibraryViewProps) {
  const [input, setInput] = useState('');
  const submitted = useRef('');
  const browseRequest = useRef(0);
  const browseInFlight = useRef<{ query: string; offset?: number } | null>(null);
  const detailRequest = useRef(0);
  const article = useRef<HTMLElement>(null);
  const [browse, setBrowse] = useState<MemoryLibraryResult<MemoryLibraryBrowse> | null>(null);
  const [listPage, setListPage] = useState(firstListPage);
  const [pagePending, setPagePending] = useState(false);
  const [pageError, setPageError] = useState<LibraryError | null>(null);
  const [selection, setSelection] = useState<({ id: string } & EntryPage) | null>(null);
  const [detail, setDetail] = useState<MemoryLibraryDetail | null>(null);
  const [detailError, setDetailError] = useState<LibraryError | null>(null);
  const [detailPending, setDetailPending] = useState(false);

  const locale = i18nService.getLanguage();
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    [locale],
  );

  const clearDetail = useCallback(() => {
    detailRequest.current += 1;
    setSelection(null);
    setDetail(null);
    setDetailError(null);
    setDetailPending(false);
  }, []);

  const readEntry = async (id: string, scope?: string, page?: EntryPage) => {
    const { offset, recordHash } = page ?? {};
    if (
      selection?.id === id &&
      selection.offset === offset &&
      (detailPending || (!detailError && detail?.entry.id === id))
    )
      return;

    const request = ++detailRequest.current;
    setSelection({ id, offset, recordHash });
    if (offset === undefined) setDetail(null);
    setDetailError(null);
    setDetailPending(true);
    let result: MemoryLibraryResult<MemoryLibraryDetail>;
    try {
      result = await window.electron.openclaw.memory.readLibraryEntry({
        library,
        agentId,
        id,
        ...(scope === undefined ? {} : { scope }),
        ...(offset === undefined ? {} : { offset }),
        ...(recordHash === undefined ? {} : { recordHash }),
      });
    } catch {
      result = { status: MemoryLibraryStatus.Failed };
    }
    if (request !== detailRequest.current) return;
    if (result.status !== MemoryLibraryStatus.Ready) {
      if (shouldClearLibrary(result.status)) {
        browseRequest.current += 1;
        browseInFlight.current = null;
        setBrowse(result);
        setPagePending(false);
        clearDetail();
        return;
      }
      setDetailError(result.status);
    } else {
      const next = result.data;
      if (recordHash && detail?.entry.id === id && detail.recordHash === recordHash) {
        const { sources, evidencePartial, history, historyPartial, historyUnavailable, related } =
          detail;
        setDetail({
          ...next,
          sources,
          evidencePartial,
          history,
          historyPartial,
          historyUnavailable,
          related,
        });
      } else {
        setDetail(next);
      }
    }
    setDetailPending(false);
  };

  const loadBrowse = useCallback(
    async (query: string, page?: ListPage) => {
      const offset = page?.offset;
      if (browseInFlight.current?.query === query && browseInFlight.current.offset === offset)
        return;
      browseInFlight.current = { query, offset };
      const request = ++browseRequest.current;
      setPagePending(Boolean(page));
      setPageError(null);
      if (!page) {
        submitted.current = query;
        clearDetail();
        setBrowse(null);
      }

      let result: MemoryLibraryResult<MemoryLibraryBrowse>;
      try {
        result = await window.electron.openclaw.memory.browseLibrary({
          library,
          agentId,
          ...(query ? { query } : {}),
          ...(offset === undefined ? {} : { offset }),
          ...(page?.snapshot === undefined ? {} : { snapshot: page.snapshot }),
          ...(page?.scope === undefined ? {} : { scope: page.scope }),
        });
      } catch {
        result = { status: MemoryLibraryStatus.Failed };
      }
      if (request !== browseRequest.current) return;
      browseInFlight.current = null;
      setPagePending(false);

      if (result.status !== MemoryLibraryStatus.Ready) {
        if (page && !shouldClearLibrary(result.status)) {
          setPageError(result.status);
        } else {
          clearDetail();
          setBrowse(result);
        }
        return;
      }
      if (page) clearDetail();
      setListPage(
        page ? { offset: page.offset, previousOffsets: page.previousOffsets } : firstListPage,
      );
      setBrowse(result);
    },
    [agentId, library, clearDetail],
  );

  useEffect(() => {
    return () => {
      browseInFlight.current = null;
      browseRequest.current += 1;
      detailRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    void loadBrowse(submitted.current);
  }, [loadBrowse, refresh]);

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void loadBrowse(input.trim());
  };
  const clearSearch = () => {
    setInput('');
    void loadBrowse('');
  };

  const t = i18nService.t.bind(i18nService);
  const knowledge = library === MemoryLibrary.Knowledge;
  const searchLabel = t(knowledge ? 'memoryKnowledgeSearch' : 'memoryWikiSearch');
  const retry = t('memoryLibraryRetry');
  const data = browse?.status === MemoryLibraryStatus.Ready ? browse.data : null;
  const selected = detail;
  const updatedAt = formatDate(dateFormatter, selected?.entry.updatedAt);
  const sources = selected?.sources ?? [];
  const history = selected?.history ?? [];
  const related = selected?.related ?? [];
  const provenance =
    sources.length > 0 ||
    Boolean(selected?.evidencePartial) ||
    history.length > 0 ||
    Boolean(selected?.historyPartial || selected?.historyUnavailable);
  const EntryIcon = knowledge ? DocumentTextIcon : BookOpenIcon;
  const previousOffset: number | undefined = listPage.previousOffsets[listPage.previousOffsets.length - 1];
  const nextOffset = data?.nextOffset;
  const showListPage = (offset: number, previousOffsets: number[]) =>
    void loadBrowse(submitted.current, {
      offset,
      previousOffsets,
      scope: data?.scope,
      snapshot: data?.snapshot,
    });

  return (
    <section
      className="memory-library"
      aria-label={t(knowledge ? 'memoryKnowledgeTab' : 'memoryWikiTab')}
    >
      <div className="memory-library-surface rounded-2xl border border-border bg-surface">
        <form
          className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3"
          onSubmit={submitSearch}
          aria-label={searchLabel}
        >
          <label className="relative min-w-0 flex-[1_1_14rem]">
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            />
            <input
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={input}
              maxLength={knowledge ? knowledgeQueryLimit : undefined}
              onChange={event => setInput(event.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm text-foreground outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-primary/40"
            />
          </label>
          <button type="submit" className="memory-library-action">
            {t('memoryLibrarySearchAction')}
          </button>
          {(input || submitted.current) && (
            <button type="button" className="memory-library-action" onClick={clearSearch}>
              {t('memoryLibraryClearSearch')}
            </button>
          )}
        </form>

        {browse === null ? (
          <p className="memory-library-message" role="status">
            {t('memoryLibraryLoading')}
          </p>
        ) : browse.status !== MemoryLibraryStatus.Ready ? (
          <div className="memory-library-message" role="status">
            <p>{t(getErrorLabel(browse.status, library))}</p>
            <button
              type="button"
              className="memory-library-action mt-3"
              onClick={() => void loadBrowse(submitted.current)}
            >
              {retry}
            </button>
          </div>
        ) : data && data.entries.length === 0 && previousOffset === undefined ? (
          <div className="memory-library-message" role="status">
            <p>
              {t(
                submitted.current
                  ? 'memoryLibraryNoMatches'
                  : knowledge
                    ? 'memoryKnowledgeEmpty'
                    : data.overviewHasPages
                      ? 'memoryWikiOverviewEmpty'
                      : 'memoryWikiEmpty',
              )}
            </p>
            {data.limited && <p className="mt-2 text-xs">{t('memoryLibraryListLimited')}</p>}
          </div>
        ) : (
          data && (
            <div
              className={`memory-library-columns${provenance ? ' memory-library-with-provenance' : ''}`}
            >
              <aside className="memory-library-entries" aria-label={t('memoryLibraryEntries')}>
                <h2 className="px-2 pb-2 text-xs font-semibold text-secondary">
                  {t(submitted.current ? 'memorySearchResultsTitle' : 'memoryLibraryEntries')}
                </h2>
                <ul className="space-y-1">
                  {data.entries.map(entry => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        aria-pressed={selection?.id === entry.id}
                        className="memory-library-entry"
                        onClick={() => void readEntry(entry.id, data.scope)}
                      >
                        <EntryIcon
                          aria-hidden="true"
                          className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                        />
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-medium">
                            {entry.title}
                          </span>
                          <EntryMetadata entry={entry} formatter={dateFormatter} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {data.limited && (
                  <p className="px-2 pt-3 text-xs text-secondary">
                    {t('memoryLibraryListLimited')}
                  </p>
                )}
                {pageError && (
                  <p role="status" className="px-2 pt-3 text-xs text-danger">
                    {t(getErrorLabel(pageError, library))}
                  </p>
                )}
                {(previousOffset !== undefined || nextOffset !== undefined) && (
                  <div className="mt-3 flex flex-wrap gap-2" aria-busy={pagePending}>
                    {previousOffset !== undefined && (
                      <button
                        type="button"
                        disabled={pagePending}
                        className="memory-library-action"
                        onClick={() =>
                          showListPage(previousOffset, listPage.previousOffsets.slice(0, -1))
                        }
                      >
                        {t('memoryLibraryPreviousResults')}
                      </button>
                    )}
                    {nextOffset !== undefined && (
                      <button
                        type="button"
                        disabled={pagePending}
                        className="memory-library-action"
                        onClick={() =>
                          showListPage(nextOffset, [...listPage.previousOffsets, listPage.offset])
                        }
                      >
                        {t('memoryLibraryNextResults')}
                      </button>
                    )}
                  </div>
                )}
              </aside>

              <article
                className="memory-library-record"
                aria-label={t('memoryLibraryEntryContent')}
                aria-busy={detailPending}
                tabIndex={-1}
                ref={article}
              >
                {selected ? (
                  <>
                    <header>
                      <div className="mb-2 flex flex-wrap gap-2 text-xs">
                        <span className="rounded-md bg-primary/10 px-2 py-1 text-primary">
                          {localize(selected.entry.kind, kindLabels)}
                        </span>
                        {selected.entry.lifecycle && (
                          <span className="rounded-md bg-surface-raised px-2 py-1 text-secondary">
                            {localize(selected.entry.lifecycle, lifecycleLabels)}
                          </span>
                        )}
                      </div>
                      <h2 className="break-words text-xl font-semibold text-foreground">
                        {selected.entry.title}
                      </h2>
                      {updatedAt && <p className="mt-1 text-xs text-secondary">{updatedAt}</p>}
                    </header>
                    <LibraryBody body={selected.body} />
                    {selected.partial && (
                      <p className="mt-3 text-xs text-secondary">{t('memoryLibraryBodyPartial')}</p>
                    )}
                    {(selected.nextOffset !== undefined || selection?.offset !== undefined) && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {selected.nextOffset !== undefined && (
                          <button
                            type="button"
                            className="memory-library-action"
                            disabled={detailPending}
                            onClick={() =>
                              void readEntry(selected.entry.id, data.scope, {
                                offset: selected.nextOffset,
                                recordHash: selected.recordHash,
                              })
                            }
                          >
                            {t('memoryLibraryNextPage')}
                          </button>
                        )}
                        {selection?.offset !== undefined && (
                          <button
                            type="button"
                            className="memory-library-action"
                            disabled={detailPending}
                            onClick={() => void readEntry(selected.entry.id, data.scope)}
                          >
                            {t('memoryLibraryFirstPage')}
                          </button>
                        )}
                      </div>
                    )}
                    {related.length > 0 && (
                      <div className="mt-5">
                        <h3 className="mb-2 text-xs font-semibold text-secondary">
                          {t('memoryLibraryRelated')}
                        </h3>
                        <ul className="flex flex-wrap gap-2">
                          {related.map(entry => (
                            <li key={entry.id} className="min-w-0">
                              <button
                                type="button"
                                className="memory-library-action break-words text-left"
                                onClick={() => {
                                  article.current?.focus();
                                  void readEntry(entry.id, data.scope);
                                }}
                              >
                                {entry.title}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                ) : !detailPending && !detailError && data.entries.length > 0 ? (
                  <p className="text-sm text-secondary">{t('memoryLibraryChooseEntry')}</p>
                ) : null}
                {detailError && selection && (
                  <div role="status" className={selected ? 'mt-3' : undefined}>
                    <p className="text-sm text-secondary">
                      {t(getErrorLabel(detailError, library, true))}
                    </p>
                    <button
                      type="button"
                      className="memory-library-action mt-3"
                      onClick={() => void readEntry(selection.id, data.scope, selection)}
                    >
                      {retry}
                    </button>
                  </div>
                )}
                {detailPending && (
                  <p role="status" className="mt-3 flex items-center gap-2 text-sm text-secondary">
                    <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
                    {t('memoryLibraryEntryLoading')}
                  </p>
                )}
              </article>

              {selected && provenance && (
                <aside
                  className="memory-library-provenance"
                  aria-label={t('memoryLibraryProvenance')}
                >
                  {(sources.length > 0 || selected.evidencePartial) && (
                    <section>
                      <h3 className="text-sm font-semibold text-foreground">
                        {t(knowledge ? 'memoryKnowledgeEvidence' : 'memoryWikiSources')}
                      </h3>
                      <ul className="mt-2 space-y-2">
                        {sources.map((source, index) => (
                          <li
                            key={index}
                            className="rounded-xl border border-border bg-surface px-3 py-2"
                          >
                            {source.label && (
                              <p className="break-words text-sm font-medium text-foreground">
                                {source.label}
                              </p>
                            )}
                            <p className="mt-1 flex flex-wrap gap-2 text-xs text-secondary empty:hidden">
                              {source.startLine !== undefined && (
                                <span>
                                  L{source.startLine}
                                  {source.endLine !== undefined &&
                                    source.endLine !== source.startLine &&
                                    `–${source.endLine}`}
                                </span>
                              )}
                              {source.verified !== undefined && (
                                <span>
                                  {t(
                                    source.verified
                                      ? 'memoryLibraryVerified'
                                      : 'memoryLibraryUnverified',
                                  )}
                                </span>
                              )}
                              {source.truncated && <span>{t('memoryLibraryExcerptPartial')}</span>}
                            </p>
                            {source.excerpt && (
                              <blockquote className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-secondary">
                                {source.excerpt}
                              </blockquote>
                            )}
                          </li>
                        ))}
                      </ul>
                      {selected.evidencePartial && (
                        <p className="mt-2 text-xs text-secondary">
                          {t('memoryLibraryEvidencePartial')}
                        </p>
                      )}
                    </section>
                  )}
                  {(history.length > 0 ||
                    selected.historyPartial ||
                    selected.historyUnavailable) && (
                    <section className="mt-4">
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('memoryLibraryHistory')}
                      </h3>
                      <ol className="mt-2 space-y-2 border-l border-border pl-3">
                        {history.map(revision => {
                          const date = formatDate(dateFormatter, revision.timestamp);
                          return (
                            <li key={revision.revision} className="text-xs text-secondary">
                              <span className="font-medium text-foreground">
                                {t('memoryLibraryRevision').replace(
                                  '{{revision}}',
                                  String(revision.revision),
                                )}
                              </span>
                              {date && ` · ${date}`}
                              {revision.action && (
                                <span className="block break-words">{revision.action}</span>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                      {selected.historyPartial && (
                        <p className="mt-2 text-xs text-secondary">
                          {t('memoryLibraryHistoryPartial')}
                        </p>
                      )}
                      {selected.historyUnavailable && (
                        <p className="mt-2 text-xs text-secondary">
                          {t('memoryLibraryHistoryUnavailable')}
                        </p>
                      )}
                    </section>
                  )}
                </aside>
              )}
            </div>
          )
        )}
      </div>
    </section>
  );
}
