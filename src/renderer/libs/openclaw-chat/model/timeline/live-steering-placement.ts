import type { AssistantTurn, TurnItem } from '../chat-transcript-state';
import type { readSteeringHistoryOwners } from '../history/optimistic-history-tail';
import { readCommittedSteerTargetRunId, readCommittedUserInputKey } from '../history/session-message-apply';
import { readNativeHistorySlot } from '../history/transcript-identity';
import type { HistoryMessageTimelineItem, PersistedTimelineItem } from './project-history-timeline';

interface SteeringPlacementScope {
  sessionId: string | null;
  historyGeneration: number;
  client: object | null;
  clientGeneration: number | undefined;
}

interface SteeringPlacements {
  scope: SteeringPlacementScope;
  runId: string;
  inputs: Map<string, ReadonlySet<string>>;
}

export type LiveSteeringBoundaries = ReadonlyMap<number, readonly HistoryMessageTimelineItem[]>;

interface HistorySteeringAnchor {
  row: HistoryMessageTimelineItem;
  position: number;
}

interface HistorySteeringCut extends HistorySteeringAnchor {
  inputKey: string;
  preceding: readonly HistorySteeringAnchor[];
}

const placements = new WeakMap<AssistantTurn, SteeringPlacements>();
const guideCuts = new WeakMap<readonly PersistedTimelineItem[], {
  owners: NonNullable<ReturnType<typeof readSteeringHistoryOwners>>;
  cuts: readonly HistorySteeringCut[];
}>();

function matchesScope(left: SteeringPlacementScope, right: SteeringPlacementScope): boolean {
  return left.sessionId === right.sessionId && left.historyGeneration === right.historyGeneration &&
    left.client === right.client && left.clientGeneration === right.clientGeneration;
}

function isCumulativeSteeringText(item: TurnItem): boolean {
  return item.type === 'content' && (item.chatFallback === true ||
    (!item.assistantItemId && !item.preambleItemId && item.status === 'streaming'));
}

export function rememberLiveSteeringDispatch(
  turn: AssistantTurn | null,
  scope: SteeringPlacementScope,
  expectedRunId: string,
  idempotencyKey: string,
): void {
  if (!turn || turn.status !== 'running' || turn.sessionId !== scope.sessionId || turn.runId !== expectedRunId) return;
  const observed = new Set(turn.items.filter(item => !isCumulativeSteeringText(item)).map(item => item.id));
  if (!observed.size) return;
  let entry = placements.get(turn);
  if (!entry || entry.runId !== expectedRunId || !matchesScope(entry.scope, scope)) {
    entry = { scope, runId: expectedRunId, inputs: new Map() };
    placements.set(turn, entry);
  }
  entry.inputs.set(`${idempotencyKey}:user`, observed);
}

export function projectLiveSteeringPlacement(
  source: AssistantTurn | null,
  visible: AssistantTurn | null,
  scope: SteeringPlacementScope,
  history: readonly PersistedTimelineItem[],
  owners: NonNullable<ReturnType<typeof readSteeringHistoryOwners>>,
): { turn: AssistantTurn; boundaries: LiveSteeringBoundaries } | undefined {
  if (!visible?.items.length) return;
  const entry = source && placements.get(source);
  const inputs = entry && entry.runId === visible.runId && matchesScope(entry.scope, scope) ? entry.inputs : null;
  if (!inputs && !owners.toolCallPositions.size) return;
  let index = guideCuts.get(history);
  if (index?.owners !== owners) {
    const cuts: HistorySteeringCut[] = [];
    let preceding: HistorySteeringAnchor[] = [];
    for (const row of history) {
      if (row.kind !== 'history-message') continue;
      if (readCommittedSteerTargetRunId(row.message) === owners.runId) {
        const inputKey = readCommittedUserInputKey(row.message);
        const position = inputKey ? owners.guidePositions.get(inputKey) : undefined;
        if (inputKey && position !== undefined) {
          cuts.push({ row, inputKey, position, preceding });
          preceding = [];
        }
      } else if (owners.toolCallPositions.size) {
        const slot = readNativeHistorySlot(row.message);
        if (!slot) continue;
        const anchor = owners.assistantPositions.get(slot.id);
        if (anchor && anchor.seq === slot.seq) preceding.push({ row, position: anchor.index });
      }
    }
    index = { owners, cuts };
    guideCuts.set(history, index);
  }
  const { cuts } = index;
  if (!cuts.length) return;

  // Place each live item using its own evidence. A recovered Tool can be
  // appended after a newer live reply even when its durable call is earlier.
  const segments: Array<Array<{ item: TurnItem; callPosition?: number }>> = Array.from({ length: cuts.length + 1 }, () => []);
  const observed = cuts.map(cut => inputs?.get(cut.inputKey));
  for (const item of visible.items) {
    const call = item.type === 'tool' && item.runId === owners.runId ? owners.toolCallPositions.get(item.toolCallId) : null;
    const before = isCumulativeSteeringText(item) ? -1 : cuts.findIndex((cut, index) =>
      call ? call.index < cut.position : observed[index]?.has(item.id),
    );
    segments[before < 0 ? cuts.length : before].push({ item, callPosition: call?.index });
  }
  if (segments[cuts.length].length === visible.items.length) return;

  const boundaries = new Map<number, HistoryMessageTimelineItem[]>();
  const items: TurnItem[] = [];
  const insertBoundary = (row: HistoryMessageTimelineItem) => {
    if (!items.length) return;
    const rows = boundaries.get(items.length);
    if (rows) rows.push(row);
    else boundaries.set(items.length, [row]);
  };
  for (const [index, cut] of cuts.entries()) {
    const segment = segments[index];
    if (cut.preceding.length && segment.some(row => row.callPosition !== undefined)) {
      const subsegments = new Map<number, TurnItem[]>();
      let nextAnchor = cut.preceding.length;
      // Already observed siblings keep their order within this guide interval.
      // Only a matching durable call locates output inside the saved prefix.
      for (let i = segment.length - 1; i >= 0; i -= 1) {
        const { item, callPosition } = segment[i];
        let anchor = nextAnchor;
        if (callPosition !== undefined) {
          const found = cut.preceding.findIndex(row => row.position > callPosition);
          anchor = found < 0 ? cut.preceding.length : found;
          nextAnchor = Math.min(nextAnchor, anchor);
        }
        const rows = subsegments.get(anchor);
        if (rows) rows.push(item);
        else subsegments.set(anchor, [item]);
      }
      for (const [anchor, rows] of [...subsegments].sort(([left], [right]) => left - right)) {
        for (const row of rows.reverse()) items.push(row);
        if (anchor < cut.preceding.length) insertBoundary(cut.preceding[anchor].row);
      }
    } else {
      for (const { item } of segment) items.push(item);
    }
    insertBoundary(cut.row);
  }
  for (const { item } of segments[cuts.length]) items.push(item);
  return { turn: { ...visible, items }, boundaries };
}
