import type { ThinkingItem, ToolItem } from '../../model/chat-transcript-state';
import type { ProcessSummaryTimelineItem } from '../../model/timeline/project-turn-items';
import type {
  CompletedProcessTimelineItem,
  SourceTimelineItem,
} from '../../model/timeline/timeline-avatar-state';

const AUTO_FOLD_ATTRIBUTE = 'data-process-auto-fold';
const AUTO_FOLD_SIZE = '--process-auto-fold-size';
const AUTO_FOLD_DURATION = '--process-auto-fold-duration';
const COLLAPSE_DURATION_MS = 240;
const SOURCE_SELECTOR = [
  '[data-history-key]',
  '[data-process-summary-key]',
  '[data-message-disclosure-owner]',
  '[data-live-process-id]',
  '[data-inline-process-id]',
  'details[data-tool-identity]',
].join(',');

type FoldGroup = CompletedProcessTimelineItem | ProcessSummaryTimelineItem;

interface SourceBounds {
  element: HTMLElement;
  top: number;
  bottom: number;
  visible: boolean;
}

interface PendingFold {
  extent: number;
  element: HTMLDetailsElement | null;
  window: Window;
  frame: number | null;
  deadline: number | null;
  size: number | null;
  timer: number | null;
  transitionEnd: ((event: Event) => void) | null;
}

interface ProcessGroup {
  kind: FoldGroup['kind'];
  rowIdentity: string;
  sources: ReadonlySet<string>;
  element: HTMLDetailsElement | null;
  expanded: boolean;
  pending: PendingFold | null;
  ref: (element?: Element) => void;
}

interface AnswerHandoffSource {
  anchor: { key: string; displayKey: string };
  answer: HTMLElement;
  row: HTMLElement;
  size: number;
  deadline: number | null;
}

function processIdentity(type: string, id: string): string {
  return JSON.stringify(['process', type, id]);
}

function rowIdentity(key: string): string {
  return JSON.stringify(['row', key]);
}

function toolIdentity(runId: string, callId: string): string {
  return JSON.stringify(['tool-call', runId, callId]);
}

function addProcessIdentities(identities: Set<string>, process: ThinkingItem | ToolItem): void {
  identities.add(processIdentity(process.type, process.id));
  if (process.type === 'tool' && process.runId && process.toolCallId) {
    identities.add(toolIdentity(process.runId, process.toolCallId));
  }
}

function sourceIdentities(items: readonly SourceTimelineItem[]): Set<string> {
  const identities = new Set<string>();
  for (const item of items) {
    identities.add(rowIdentity(item.key));
    if (item.kind === 'process-summary') {
      for (const process of item.items) addProcessIdentities(identities, process);
    } else if ('item' in item &&
      (item.item.type === 'thinking' || item.item.type === 'tool')) {
      addProcessIdentities(identities, item.item);
    }
  }
  return identities;
}

function elementIdentities(element: HTMLElement): string[] {
  const identities: string[] = [];
  const key = element.dataset.historyKey ?? element.dataset.processSummaryKey;
  if (key) identities.push(rowIdentity(key));
  const toolCall = element.dataset.toolIdentity ?? element.dataset.processSummaryLastTool;
  if (toolCall) {
    try {
      const identity: unknown = JSON.parse(toolCall);
      if (Array.isArray(identity) && identity.length === 2 &&
        typeof identity[0] === 'string' && identity[0] && typeof identity[1] === 'string' && identity[1]) {
        identities.push(toolIdentity(identity[0], identity[1]));
      }
    } catch {
      // An invalid tool marker cannot identify a source row.
    }
  }
  if (element.dataset.processSummaryTail) {
    try {
      const tail: unknown = JSON.parse(element.dataset.processSummaryTail);
      if (Array.isArray(tail) && (tail[0] === 'thinking' || tail[0] === 'tool') &&
        typeof tail[1] === 'string')
        identities.push(processIdentity(tail[0], tail[1]));
    } catch {
      // Only the exact typed native tail can bridge a renamed summary.
    }
  }
  if (element.dataset.messageDisclosureOwner) {
    try {
      const owner: unknown = JSON.parse(element.dataset.messageDisclosureOwner);
      if (Array.isArray(owner) && typeof owner[0] === 'string')
        identities.push(rowIdentity(owner[0]));
    } catch {
      // Unknown presentation markers cannot establish a source identity.
    }
  }
  const processId = element.dataset.liveProcessId ?? element.dataset.inlineProcessId;
  if (processId) {
    const type = element.closest('.chat-group--streaming-thinking, .process-summary__item--thinking')
      ? 'thinking'
      : element.closest('.process-live--tool, .process-summary__item--tool')
        ? 'tool'
        : null;
    if (type) identities.push(processIdentity(type, processId));
  }
  return identities;
}

function insideHiddenDisclosure(element: HTMLElement): boolean {
  let closed = element.closest('details:not([open])');
  while (closed) {
    // A closed details still displays its own summary, including its descendants.
    const summary = closed.firstElementChild;
    if (summary?.tagName !== 'SUMMARY' || !summary.contains(element)) return true;
    closed = closed.parentElement?.closest('details:not([open])') ?? null;
  }
  return false;
}

/** Bridges the layout while previously visible process rows move into a disclosure. */
export class CompletedProcessMotion {
  private scope: string | null = null;
  private readonly groups = new Map<string, ProcessGroup>();
  private readonly seenGroups = new Set<string>();
  private readonly consumedSources = new Set<string>();
  private readonly sources = new Map<string, SourceBounds>();
  private readonly flatSources = new Map<string, SourceBounds>();
  private readonly answerHandoffSources = new Map<string, AnswerHandoffSource>();
  private readonly approvedAnswerHandoffs = new Map<string, { source: AnswerHandoffSource; historyKey: string }>();

  constructor(private readonly host: HTMLElement) {}

  get pendingAnswerHandoffs(): AnswerHandoffSource['anchor'][] {
    return [...this.answerHandoffSources.values()].map(source => source.anchor);
  }

  approveAnswerHandoff(anchorKey: string, historyKey: string, processKey: string): void {
    const source = this.answerHandoffSources.get(anchorKey);
    if (source) this.approvedAnswerHandoffs.set(rowIdentity(processKey), { source, historyKey });
  }

  reset(scope: string | null): void {
    if (this.scope === scope) return;
    for (const group of this.groups.values()) this.stop(group);
    this.groups.clear();
    this.seenGroups.clear();
    this.consumedSources.clear();
    this.sources.clear();
    this.flatSources.clear();
    this.answerHandoffSources.clear();
    this.approvedAnswerHandoffs.clear();
    this.scope = scope;
  }

  capture(root: ParentNode): void {
    this.sources.clear();
    this.flatSources.clear();
    this.answerHandoffSources.clear();
    this.approvedAnswerHandoffs.clear();
    if (this.scope === null || !this.host.isConnected) return;
    for (const group of this.groups.values()) {
      if (group.pending) this.measurePending(group.pending);
    }
    const viewport = this.host.getBoundingClientRect();
    const rowBounds = new Map<Element, DOMRect>();
    for (const element of root.querySelectorAll<HTMLElement>(SOURCE_SELECTOR)) {
      if (element.closest('.completed-process') || insideHiddenDisclosure(element)) continue;
      // Native takeover can retain only an inner process ID. Its displayed source
      // still includes the enclosing summary's header, padding and open contents.
      const enclosingSummary = element.closest<HTMLElement>('.process-summary-group');
      const source = enclosingSummary ?? element;
      const row = source.closest<HTMLElement>('.history-viewport-row, .chat-group') ?? source;
      let bounds = rowBounds.get(row);
      if (!bounds) {
        bounds = row.getBoundingClientRect();
        rowBounds.set(row, bounds);
      }
      if (bounds.height <= 0) continue;
      const sourceBounds = { element: row, top: bounds.top, bottom: bounds.bottom,
        visible: bounds.bottom > viewport.top && bounds.top < viewport.bottom };
      const flat = !enclosingSummary && element.closest('[data-live-process-id]');
      for (const identity of elementIdentities(element)) {
        this.sources.set(identity, sourceBounds);
        if (flat) this.flatSources.set(identity, sourceBounds);
      }
    }
    this.captureAnswerHandoffs(root, viewport, rowBounds);
  }

  private captureAnswerHandoffs(root: ParentNode, viewport: DOMRect, rowBounds: Map<Element, DOMRect>): void {
    for (const group of this.groups.values()) {
      const details = group.element;
      const pending = group.pending;
      if (group.kind !== 'process-summary' || !pending || !details || details.open) continue;
      const row = details.closest<HTMLElement>('.chat-container > .chat-group--timeline');
      const answer = row?.nextElementSibling as HTMLElement | null;
      if (!row || !answer?.matches('.chat-group--content[data-reading-anchor][data-group-key]')) continue;
      const key = answer.dataset.readingAnchor;
      const displayKey = answer.dataset.groupKey;
      if (!key || !displayKey) continue;
      const bounds = rowBounds.get(row) ?? row.getBoundingClientRect();
      if (bounds.height <= 0 || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) continue;
      this.answerHandoffSources.set(key, { anchor: { key, displayKey }, answer, row, size: bounds.height, deadline: pending.deadline });
    }
    if (!this.answerHandoffSources.size) return;
    const unique = new Set<string>();
    for (const row of root.querySelectorAll<HTMLElement>('[data-reading-anchor]')) {
      const key = row.dataset.readingAnchor;
      if (!key) continue;
      if (unique.has(key)) this.answerHandoffSources.delete(key);
      unique.add(key);
    }
  }

  ref(item: FoldGroup, expanded: boolean): (element?: Element) => void {
    const key = JSON.stringify([item.kind, item.key]);
    const sources = sourceIdentities(item.kind === 'completed-process' ? item.items : [item]);
    let group = this.groups.get(key);
    if (!group) {
      const registration: ProcessGroup = {
        kind: item.kind,
        rowIdentity: rowIdentity(item.key),
        sources: new Set(),
        element: null,
        expanded,
        pending: null,
        ref: element => {
          if (this.groups.get(key) !== registration) return;
          const next = element?.tagName === 'DETAILS' ? element as HTMLDetailsElement : null;
          if (registration.element === next) return;
          if (registration.pending) {
            this.suspend(registration.pending);
            this.clearTransient(registration.element);
            registration.pending.element = null;
          }
          registration.element = next;
        },
      };
      group = registration;
      this.groups.set(key, group);
    }
    group.sources = sources;
    group.expanded = expanded;
    if (expanded) this.stop(group);
    return group.ref;
  }

  afterRender(): void {
    this.transferReplacedFolds();
    for (const [key, group] of this.groups) {
      const details = group.element;
      if (!details?.isConnected) {
        this.stop(group);
        this.groups.delete(key);
        continue;
      }
      if (group.expanded || details.open && !group.pending) {
        this.stop(group);
        this.remember(key, group);
        continue;
      }
      const removedFlatRows = group.kind === 'process-summary'
        ? [...group.sources].flatMap(identity => {
          const bound = this.flatSources.get(identity);
          return bound && !bound.element.isConnected ? [bound] : [];
        })
        : [];
      const hasVisibleRemovedRows = removedFlatRows.some(bound => bound.visible);
      if (group.pending && !hasVisibleRemovedRows) {
        this.remember(key, group);
        if (group.pending.element !== details)
          this.stage(group, group.pending.extent, group.pending);
        continue;
      }
      if (this.seenGroups.has(key) && !hasVisibleRemovedRows) continue;
      const existingSummary = this.sources.get(group.rowIdentity);
      const bounds = group.kind === 'process-summary'
        ? hasVisibleRemovedRows ? [...removedFlatRows, ...(existingSummary ? [existingSummary] : [])] : []
        : [...group.sources].filter(identity => !this.consumedSources.has(identity))
          .flatMap(identity => this.sources.get(identity) ?? []);
      this.remember(key, group);
      if (details.parentElement?.closest('details:not([open])')) continue;
      if (!bounds.some(bound => bound.visible)) {
        if (group.kind === 'completed-process') this.continueAnswerHandoff(group, details);
        continue;
      }
      if (group.kind === 'completed-process' && !details.matches(':focus-within') &&
          bounds.some(bound => bound.visible && !bound.element.isConnected &&
            bound.element.matches('.chat-group--timeline'))) {
        // The new trigger becomes readable in place while the old process box folds.
        details.querySelector('.completed-process__trigger')?.animate?.(
          [{ opacity: 0.45 }, { opacity: 1 }],
          { duration: 180, easing: 'ease-out' },
        );
      }
      const extent = Math.max(...bounds.map(bound => bound.bottom)) -
        Math.min(...bounds.map(bound => bound.top));
      this.stop(group);
      this.stage(group, extent);
    }
    this.sources.clear();
    this.flatSources.clear();
    this.answerHandoffSources.clear();
    this.approvedAnswerHandoffs.clear();
  }

  private continueAnswerHandoff(group: ProcessGroup, details: HTMLDetailsElement): void {
    const approved = this.approvedAnswerHandoffs.get(group.rowIdentity);
    if (!approved || approved.source.row.isConnected || approved.source.answer.isConnected) return;
    const row = details.closest('.history-viewport-row') ?? details;
    const next = row.nextElementSibling;
    const answer = (next?.matches('.history-viewport-row') ? next.firstElementChild : next) as HTMLElement | null;
    if (answer?.dataset.historyKey !== approved.historyKey ||
      answer.dataset.readingAnchor !== approved.source.anchor.key) return;
    // The neighboring section occupies the same place before a proven answer.
    // This carries its layout only, without identifying any reasoning blocks.
    const { size, deadline } = approved.source;
    this.stage(group, size, { size, deadline });
  }

  private transferReplacedFolds(): void {
    // Wait for the DOM commit: an overlapping group may still be mounted.
    for (const previous of this.groups.values()) {
      const pending = previous.pending;
      if (!pending || previous.element?.isConnected ||
        (pending.deadline !== null && pending.deadline <= pending.window.performance.now())) continue;
      const replacements = [...this.groups.values()].filter(group =>
        group.kind === previous.kind && group.element?.isConnected && !group.element.open &&
        !group.expanded && !group.pending && [...group.sources].some(source => previous.sources.has(source)),
      );
      if (replacements.length !== 1) continue;
      this.suspend(pending);
      this.clearTransient(pending.element);
      pending.element = null;
      replacements[0].pending = pending;
      previous.pending = null;
    }
  }

  cancel(details: HTMLDetailsElement): void {
    for (const [key, group] of this.groups) {
      if (group.element !== details) continue;
      this.stop(group);
      this.remember(key, group);
      break;
    }
  }

  private remember(key: string, group: ProcessGroup): void {
    this.seenGroups.add(key);
    if (group.kind === 'completed-process') {
      for (const source of group.sources) this.consumedSources.add(source);
    }
  }

  private stage(group: ProcessGroup, extent: number, retained?: Pick<PendingFold, 'size' | 'deadline'>): void {
    const details = group.element;
    const ownerWindow = this.host.ownerDocument.defaultView;
    const css = (ownerWindow as (Window & typeof globalThis) | null)?.CSS;
    if (this.scope === null || !details?.isConnected || details.open || !this.host.isConnected ||
      !ownerWindow || !css?.supports('block-size', '1px')) {
      this.stop(group);
      return;
    }
    const targetSize = details.getBoundingClientRect().height;
    const targetRowSize = group.kind === 'process-summary'
      ? details.closest('.chat-group')?.getBoundingClientRect().height ?? targetSize
      : targetSize;
    const size = retained?.size ?? extent;
    const duration = retained?.deadline === null || retained?.deadline === undefined
      ? COLLAPSE_DURATION_MS
      : Math.max(0, retained.deadline - ownerWindow.performance.now());
    if (size <= 0 || targetSize <= 0 || Math.abs(size - targetRowSize) < 0.5 || duration <= 0) {
      this.stop(group);
      return;
    }
    const pending: PendingFold = {
      extent, element: details, window: ownerWindow, frame: null,
      deadline: retained?.deadline ?? null,
      size: retained?.size ?? null,
      timer: null,
      transitionEnd: null,
    };
    group.pending = pending;
    details.setAttribute(AUTO_FOLD_ATTRIBUTE, '');
    details.style.setProperty(AUTO_FOLD_SIZE, `${size}px`);
    details.style.setProperty(AUTO_FOLD_DURATION, '0ms');
    // Keep the closed contents lazy. Only the outer box bridges the old layout;
    // opening a replacement disclosure replays nested motion and shifts the answer.
    details.getBoundingClientRect();
    pending.frame = ownerWindow.requestAnimationFrame(() => {
      pending.frame = null;
      if (group.pending !== pending) return;
      if (!this.host.isConnected || !details.isConnected || group.element !== details) {
        this.stop(group);
        return;
      }
      const now = ownerWindow.performance.now();
      pending.deadline ??= now + duration;
      const remaining = Math.max(0, pending.deadline - now);
      details.style.setProperty(AUTO_FOLD_DURATION, `${remaining}ms`);
      pending.transitionEnd = event => {
        if (event.target !== details ||
          !['block-size', 'height'].includes((event as TransitionEvent).propertyName)) return;
        if (group.pending === pending) this.stop(group);
      };
      details.addEventListener('transitionend', pending.transitionEnd);
      details.style.setProperty(AUTO_FOLD_SIZE, `${targetSize}px`);
      pending.timer = ownerWindow.setTimeout(() => {
        if (group.pending === pending) this.stop(group);
      }, remaining + 80);
    });
  }

  private stop(group: ProcessGroup): void {
    if (!group.pending) return;
    this.suspend(group.pending);
    this.clearTransient(group.pending.element);
    group.pending = null;
  }

  private measurePending(pending: PendingFold): void {
    const details = pending.element;
    if (pending.deadline === null || !details?.isConnected) return;
    pending.size = Math.max(0, details.getBoundingClientRect().height);
  }

  private suspend(pending: PendingFold): void {
    this.measurePending(pending);
    if (pending.frame !== null) pending.window.cancelAnimationFrame(pending.frame);
    pending.frame = null;
    if (pending.timer !== null) pending.window.clearTimeout(pending.timer);
    pending.timer = null;
    if (pending.transitionEnd)
      pending.element?.removeEventListener('transitionend', pending.transitionEnd);
    pending.transitionEnd = null;
  }

  private clearTransient(details: HTMLDetailsElement | null): void {
    if (!details) return;
    details.removeAttribute(AUTO_FOLD_ATTRIBUTE);
    details.style.removeProperty(AUTO_FOLD_SIZE);
    details.style.removeProperty(AUTO_FOLD_DURATION);
  }
}
