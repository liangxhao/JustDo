import { isDomHTMLElement } from '@/shared/dom/ownerDocument';

const workingRowSelector = '.chat-container > .chat-group--reading-indicator';

/** Releases the space below the same answer when its working row disappears. */
export class WorkingTailMotion {
  private scope: string | null = null;
  private previous: { container: HTMLElement; row: HTMLElement; answer: HTMLElement; extent: number } | null = null;
  private historyAnswerKey?: string;
  private animation: Animation | null = null;

  get pendingAnswerHandoff(): { key: string; displayKey: string } | undefined {
    const row = this.previous?.row;
    const key = row?.dataset.readingAnchor;
    const displayKey = row?.dataset.groupKey;
    return key && displayKey ? { key, displayKey } : undefined;
  }

  approveHistoryAnswer(key: string): void {
    this.historyAnswerKey = key;
  }

  capture(root: ParentNode, following: boolean): void {
    this.previous = null;
    this.historyAnswerKey = undefined;
    if (!following) return;
    const working = root.querySelector<HTMLElement>(workingRowSelector);
    const container = working?.parentElement;
    const row = working?.previousElementSibling;
    if (!container || container.hasAttribute('data-following-history') ||
      !isDomHTMLElement(row) || !row.matches('.chat-group--assistant.chat-group--content')) return;
    const answer = row.querySelector<HTMLElement>('[data-quote-source]');
    if (!answer) return;
    this.previous = { container, row, answer, extent: this.trailingExtent(container, answer) };
  }

  afterRender(root: ParentNode): void {
    const previous = this.previous;
    this.previous = null;
    if (!previous && !this.animation) return;
    if (root.querySelector(workingRowSelector)) {
      this.cancel();
      return;
    }
    if (!previous || !previous.container.isConnected ||
      previous.container.hasAttribute('data-following-history')) return;
    const { container } = previous;
    const answer = container.contains(previous.answer) ? previous.answer : this.historyAnswer(container, previous.row);
    if (!answer) return;
    const extra = previous.extent - this.trailingExtent(container, answer);
    const ownerWindow = container.ownerDocument.defaultView;
    if (extra <= 1 || !ownerWindow || typeof container.animate !== 'function') return;
    const padding = Number.parseFloat(ownerWindow.getComputedStyle(container).paddingBottom);
    if (!Number.isFinite(padding)) return;
    this.cancel();
    const animation = container.animate(
      [{ paddingBottom: `${padding + extra}px` }, { paddingBottom: `${padding}px` }],
      { duration: 180, easing: 'ease-out' },
    );
    this.animation = animation;
    animation.pause();
    animation.currentTime = 0;
    animation.onfinish = () => { this.animation = null; };
    ownerWindow.requestAnimationFrame(() => {
      if (this.animation === animation) animation.play();
    });
  }

  reset(scope: string | null): void {
    if (scope === this.scope) return;
    this.scope = scope;
    this.previous = null;
    this.historyAnswerKey = undefined;
    this.cancel();
  }

  private cancel(): void {
    if (!this.animation) return;
    this.animation.onfinish = null;
    this.animation.cancel();
    this.animation = null;
  }

  private trailingExtent(container: HTMLElement, answer: HTMLElement): number {
    return container.getBoundingClientRect().bottom - answer.getBoundingClientRect().bottom;
  }

  private historyAnswer(container: HTMLElement, row: HTMLElement): HTMLElement | undefined {
    if (!this.historyAnswerKey) return;
    return [...container.querySelectorAll<HTMLElement>('[data-history-key][data-reading-anchor]')]
      .find(item => item.dataset.historyKey === this.historyAnswerKey &&
        item.dataset.readingAnchor === row.dataset.readingAnchor)
      ?.querySelector<HTMLElement>('[data-quote-source]') ?? undefined;
  }
}
