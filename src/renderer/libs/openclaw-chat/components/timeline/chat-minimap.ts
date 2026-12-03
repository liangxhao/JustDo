import { html, noChange, nothing } from 'lit';
import { AsyncDirective, type ChildPart, directive } from 'lit/async-directive.js';
import { repeat } from 'lit/directives/repeat.js';

import { i18nService } from '@/services/i18n';

import type { ChatMinimapEntry } from '../../model/timeline/chat-minimap';

const MIN_VISIBLE_ENTRIES = 2;
const MAX_RENDERED_ENTRIES = 250;

interface ChatMinimapOptions {
  host: HTMLElement;
  prefix: readonly ChatMinimapEntry[];
  tail: ChatMinimapEntry | null;
  allowUnkeyedAnchors: boolean;
  navigate: (entry: ChatMinimapEntry, index: number) => boolean;
  bind: (minimap: ChatMinimapHandle, connected: boolean) => void;
}

export interface ChatMinimapHandle {
  refresh(): void;
}

/** Updates the navigation independently of the message timeline. */
class ChatMinimapDirective extends AsyncDirective implements ChatMinimapHandle {
  private options?: ChatMinimapOptions;
  private prefixIndices = new Map<string, number>();
  private activeAnchor: string | null = null;
  private hoveredAnchor: string | null = null;
  private previewTop = 0;
  private frame: number | null = null;

  render(_options: ChatMinimapOptions): unknown {
    return noChange;
  }

  update(_part: ChildPart, [options]: [ChatMinimapOptions]): unknown {
    const previous = this.options;
    this.options = options;
    if (previous?.prefix !== options.prefix) {
      this.prefixIndices = new Map(options.prefix.map((entry, index) => [entry.anchorKey, index]));
    }
    if (!previous && this.isConnected) options.bind(this, true);
    if (this.entryCount < MIN_VISIBLE_ENTRIES) {
      this.activeAnchor = null;
      this.hoveredAnchor = null;
      return nothing;
    }
    if (previous?.prefix !== options.prefix || previous.tail?.anchorKey !== options.tail?.anchorKey ||
      previous.allowUnkeyedAnchors !== options.allowUnkeyedAnchors) {
      this.refresh();
    }
    return this.template();
  }

  refresh(): void {
    if (!this.isConnected || this.frame !== null || this.entryCount < MIN_VISIBLE_ENTRIES) return;
    this.frame = this.options?.host.ownerDocument.defaultView?.requestAnimationFrame(() => {
      this.frame = null;
      this.syncActiveAnchor();
    }) ?? null;
  }

  protected disconnected(): void {
    if (this.frame !== null) {
      this.options?.host.ownerDocument.defaultView?.cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.options?.bind(this, false);
  }

  protected reconnected(): void {
    this.options?.bind(this, true);
    this.refresh();
  }

  private get entryCount(): number {
    const { prefix, tail } = this.options!;
    return prefix.length + (tail ? 1 : 0);
  }

  private indexFor(anchorKey: string | null): number {
    if (anchorKey === null) return -1;
    const { prefix, tail } = this.options!;
    return tail?.anchorKey === anchorKey ? prefix.length : this.prefixIndices.get(anchorKey) ?? -1;
  }

  private entryAt(index: number): ChatMinimapEntry | null {
    const { prefix, tail } = this.options!;
    return index === prefix.length ? tail : prefix[index] ?? null;
  }

  private syncActiveAnchor(): void {
    if (!this.isConnected || this.entryCount < MIN_VISIBLE_ENTRIES) return;
    const { host, allowUnkeyedAnchors } = this.options!;
    const root = host.shadowRoot!;
    const keyed = root.querySelectorAll<HTMLElement>('[data-minimap-anchor]');
    const anchors = [...keyed].flatMap(anchor => {
      const index = this.indexFor(anchor.dataset.minimapAnchor ?? null);
      return index < 0 ? [] : [{ index, anchor }];
    });
    if (allowUnkeyedAnchors && keyed.length === 0) {
      const groups = root.querySelectorAll<HTMLElement>('.chat-container .chat-group--user');
      for (let index = 0; index < Math.min(groups.length, this.entryCount); index += 1) {
        anchors.push({ index, anchor: groups[index] });
      }
    }
    if (anchors.length === 0) return;
    anchors.sort((left, right) => left.index - right.index);

    const height = host.clientHeight;
    const activationTop = host.getBoundingClientRect().top + Math.min(120, Math.max(48, height * 0.18));
    let low = 0;
    let high = anchors.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (anchors[middle].anchor.getBoundingClientRect().top <= activationTop) low = middle + 1;
      else high = middle;
    }
    const position = host.scrollHeight - host.scrollTop - height <= 1
      ? anchors.length - 1 : Math.max(0, low - 1);
    const anchorKey = this.entryAt(anchors[position].index)?.anchorKey ?? null;
    if (this.activeAnchor === anchorKey) return;
    this.activeAnchor = anchorKey;
    this.setValue(this.template());
  }

  private template() {
    const count = this.entryCount;
    if (count < MIN_VISIBLE_ENTRIES) return nothing;

    const { prefix, tail } = this.options!;
    const activeIndex = this.indexFor(this.activeAnchor);
    const center = activeIndex >= 0 ? activeIndex : count - 1;
    const start = Math.max(0, Math.min(count - MAX_RENDERED_ENTRIES,
      center - Math.floor(MAX_RENDERED_ENTRIES / 2)));
    const end = start + MAX_RENDERED_ENTRIES;
    const entries = prefix.slice(start, end);
    if (tail && prefix.length < end) entries.push(tail);
    const hoveredIndex = this.indexFor(this.hoveredAnchor);
    if (hoveredIndex < start || hoveredIndex >= end) this.hoveredAnchor = null;
    const hoveredEntry = this.hoveredAnchor === null ? null : this.entryAt(hoveredIndex);
    return html`
      <div class="chat-minimap-overlay">
        <nav
          class="chat-minimap"
          aria-label=${i18nService.t('coworkMinimapLabel')}
          @mouseleave=${this.clearPreview}
        >
          <div class="chat-minimap__track">
            ${repeat(entries, entry => entry.key, entry => this.renderEntry(entry))}
          </div>
          ${hoveredEntry ? html`
            <div class="chat-minimap__preview" style=${`top: ${this.previewTop}px`} aria-hidden="true">
              <div class="chat-minimap__preview-user">
                ${hoveredEntry.userText || i18nService.t('coworkMinimapUserMessage')}
              </div>
              ${hoveredEntry.assistantText ? html`
                <div class="chat-minimap__preview-assistant">${hoveredEntry.assistantText}</div>
              ` : nothing}
            </div>
          ` : nothing}
        </nav>
      </div>
    `;
  }

  private renderEntry(entry: ChatMinimapEntry) {
    const active = entry.anchorKey === this.activeAnchor;
    const lineWidth = Math.min(8, 3 + Math.ceil((entry.userText.length + entry.assistantText.length) / 96));
    return html`
      <button
        type="button"
        class=${`chat-minimap__item${active ? ' chat-minimap__item--active' : ''}`}
        aria-current=${active ? 'true' : nothing}
        aria-label=${entry.userText || i18nService.t('coworkMinimapUserMessage')}
        @click=${() => this.navigate(entry)}
        @mouseenter=${(event: MouseEvent) => this.showPreview(entry, event)}
        @focus=${(event: FocusEvent) => this.showPreview(entry, event)}
        @blur=${this.clearPreview}
      >
        <span class="chat-minimap__line" style=${`--minimap-line-width: ${lineWidth}px`} aria-hidden="true"></span>
      </button>
    `;
  }

  private navigate(entry: ChatMinimapEntry): void {
    if (!this.options?.navigate(entry, this.indexFor(entry.anchorKey)) || !this.isConnected) return;
    this.activeAnchor = entry.anchorKey;
    this.setValue(this.template());
  }

  private showPreview(entry: ChatMinimapEntry, event: Event): void {
    const target = event.currentTarget as HTMLElement;
    const minimap = target.closest<HTMLElement>('.chat-minimap');
    if (!minimap) return;
    const targetRect = target.getBoundingClientRect();
    const minimapRect = minimap.getBoundingClientRect();
    const targetCenter = targetRect.top + targetRect.height / 2 - minimapRect.top;
    this.previewTop = Math.max(28, Math.min(minimapRect.height - 28, targetCenter));
    this.hoveredAnchor = entry.anchorKey;
    this.setValue(this.template());
  }

  private readonly clearPreview = (): void => {
    if (this.hoveredAnchor === null) return;
    this.hoveredAnchor = null;
    this.setValue(this.template());
  };
}

export const chatMinimap = directive(ChatMinimapDirective);
