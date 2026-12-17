import type { SessionEvent } from '@deepseek-ai/dsh-session';

import type { ChromeActivity, ChromeActivityMarker } from '../../shared/chrome/session.js';

/** Chrome history projects native UI events without adding transcript messages. */
export class ChromeActivityProjection {
  private markers = new Map<string, ChromeActivityMarker>();
  private markerSnapshot?: ChromeActivityMarker[];
  private compaction?: { id: string; turn: number | null; afterMessageId?: string; startedAt: number };

  append(event: SessionEvent, afterMessageId?: string) {
    if (event.type === 'todo/write') {
      const id = 'todo:' + event.seq;
      this.put({ id, kind: 'todo', afterMessageId, tasks: event.data.todos });
      return true;
    }
    if (event.type === 'compaction/start') {
      const id = 'compaction:' + event.data.compactionId;
      this.compaction = { id, turn: event.data.turn, afterMessageId, startedAt: event.time };
      return true;
    }
    if (event.type !== 'compaction/summary' && event.type !== 'compaction/end') return false;
    const id = 'compaction:' + event.data.compactionId;
    const active = this.compaction;
    if (!active || active.id !== id) return false;
    if (event.type === 'compaction/summary') {
      const { summary, shadowedTokenCount, usage } = event.data;
      this.put({ id, kind: 'compaction', afterMessageId: active.afterMessageId,
        summary: summary.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n'),
        shadowedTokens: shadowedTokenCount,
        ...(usage && { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } }),
      });
      return true;
    }
    if (event.data.turn !== active.turn) return false;
    this.compaction = undefined;
    const marker = this.markers.get(id);
    const failed = event.data.error !== undefined;
    if (marker?.kind === 'compaction') this.put({ ...marker, status: failed ? 'failed' : 'completed' });
    else if (failed) this.put({ id, kind: 'compaction', afterMessageId: active.afterMessageId, status: 'failed' });
    return true;
  }

  private put(marker: ChromeActivityMarker) {
    this.markers.set(marker.id, marker);
    this.markerSnapshot = undefined;
  }

  finishReplay() {
    this.compaction = undefined;
  }

  snapshot(live: boolean): ChromeActivity | undefined {
    const active = live ? this.compaction : undefined;
    if (!active && !this.markers.size) return;
    this.markerSnapshot ??= [...this.markers.values()];
    return { markers: this.markerSnapshot, ...(active && { compacting: { id: active.id, startedAt: active.startedAt } }) };
  }
}
