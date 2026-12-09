import { ipcMain } from 'electron';

import {
  canStartWorkboardCard,
  isValidWorkboardBoardId,
  isWorkboardPriority,
  isWorkboardStatus,
  WORKBOARD_STATUSES,
  type WorkboardBoardSummary,
  type WorkboardCard,
  workboardCardHasLiveExecution,
  type WorkboardCardInput,
  type WorkboardCardPatch,
  type WorkboardDispatchSummary,
  WorkboardErrorCode,
  WorkboardIpc,
  type WorkboardResult,
  type WorkboardSessionResolution,
  type WorkboardSnapshot,
  type WorkboardStartResult,
} from '../../../shared/openclaw/workboard';
import type { OpenClawRuntimeAdapter } from '../../engine';

type WorkboardHandlerDependencies = {
  getRuntime: () => OpenClawRuntimeAdapter | null;
};

type GatewayCardResult = { card?: WorkboardCard };
type WorkboardRequest = <T>(method: string, params?: unknown) => Promise<T>;
type WorkboardCardCursor = { position: number; createdAt: number; id: string };
type GatewayListResult = {
  cards: WorkboardCard[];
  boards?: WorkboardBoardSummary[];
  statuses?: unknown;
  nextCursor?: WorkboardCardCursor;
  revision?: { epoch: string; revision: number; boardId?: string; sessionKey?: string; references?: string };
};
type GatewayAgentsResult = {
  defaultId?: unknown;
  agents?: Array<{ id?: unknown }>;
};
type GatewayDispatchResult = Record<string, unknown>;
type GatewayStartResult = {
  card?: WorkboardCard;
  sessionKey?: string;
  runId?: string;
};
type GatewaySessionRow = {
  key?: unknown;
  hasActiveRun?: unknown;
};
type GatewaySessionsResult = {
  sessions?: GatewaySessionRow[];
  hasMore?: boolean;
  totalCount?: number;
};

type GatewayChatAbortResult = {
  aborted?: boolean;
  runIds?: unknown;
};

const WORKBOARD_CARD_TITLE_MAX_LENGTH = 180;
const WORKBOARD_CARD_NOTES_MAX_LENGTH = 4_000;
const WORKBOARD_CARD_LABEL_MAX_LENGTH = 40;

const normalizeId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized && normalized.length <= 256 ? normalized : null;
};

const normalizeLabels = (value: unknown): string[] | null => {
  if (!Array.isArray(value) || value.length > 12) return null;
  const labels = value.map(label => (typeof label === 'string' ? label.trim() : ''));
  if (labels.some(label => !label || label.length > WORKBOARD_CARD_LABEL_MAX_LENGTH)) return null;
  return [...new Set(labels)];
};

const normalizeOptionalString = (value: unknown, maxLength: number): string | undefined | null => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length <= maxLength ? normalized : null;
};

export const normalizeWorkboardCardInput = (value: unknown): WorkboardCardInput | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const title = normalizeOptionalString(source.title, WORKBOARD_CARD_TITLE_MAX_LENGTH);
  const notes = normalizeOptionalString(source.notes, WORKBOARD_CARD_NOTES_MAX_LENGTH);
  const agentId = normalizeOptionalString(source.agentId, 256);
  const sessionKey = normalizeOptionalString(source.sessionKey, 240);
  const boardId = normalizeOptionalString(source.boardId, 80);
  const labels = normalizeLabels(source.labels);
  if (
    !title ||
    notes === null ||
    agentId === null ||
    sessionKey === null ||
    boardId === null ||
    (boardId !== undefined && boardId !== '' && !isValidWorkboardBoardId(boardId)) ||
    labels === null ||
    !isWorkboardStatus(source.status) ||
    !isWorkboardPriority(source.priority)
  ) {
    return null;
  }
  return {
    title,
    notes,
    status: source.status,
    priority: source.priority,
    labels,
    agentId,
    sessionKey,
    boardId,
  };
};

export const normalizeWorkboardCardPatch = (value: unknown): WorkboardCardPatch | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const allowed = new Set([
    'title',
    'notes',
    'status',
    'priority',
    'labels',
    'agentId',
    'sessionKey',
  ]);
  if (Object.keys(source).length === 0 || Object.keys(source).some(key => !allowed.has(key))) {
    return null;
  }
  const patch: WorkboardCardPatch = {};
  if ('title' in source) {
    const title = normalizeOptionalString(source.title, WORKBOARD_CARD_TITLE_MAX_LENGTH);
    if (!title) return null;
    patch.title = title;
  }
  if ('notes' in source) {
    const notes = normalizeOptionalString(source.notes, WORKBOARD_CARD_NOTES_MAX_LENGTH);
    if (notes === null) return null;
    patch.notes = notes;
  }
  if ('agentId' in source) {
    const agentId = normalizeOptionalString(source.agentId, 256);
    if (agentId === null) return null;
    patch.agentId = agentId;
  }
  if ('sessionKey' in source) {
    const sessionKey = normalizeOptionalString(source.sessionKey, 240);
    if (sessionKey === null) return null;
    patch.sessionKey = sessionKey;
  }
  if ('status' in source) {
    if (!isWorkboardStatus(source.status)) return null;
    patch.status = source.status;
  }
  if ('priority' in source) {
    if (!isWorkboardPriority(source.priority)) return null;
    patch.priority = source.priority;
  }
  if ('labels' in source) {
    const labels = normalizeLabels(source.labels);
    if (!labels) return null;
    patch.labels = labels;
  }
  return patch;
};

const dispatchSummary = (value: GatewayDispatchResult): WorkboardDispatchSummary => {
  const count = (key: string): number => (Array.isArray(value[key]) ? value[key].length : 0);
  return {
    started: count('started'),
    failures: count('startFailures'),
    promoted: count('promoted'),
    blocked: count('blocked'),
    reclaimed: count('reclaimed'),
    orchestrated: count('orchestrated'),
  };
};

const chatRunWasAborted = (value: GatewayChatAbortResult): boolean =>
  value.aborted === true || (Array.isArray(value.runIds) && value.runIds.length > 0);

const defaultAgentIdFromGateway = (value: GatewayAgentsResult): string | null => {
  const defaultId = normalizeId(value.defaultId);
  if (defaultId) return defaultId;
  const agentIds = (value.agents ?? [])
    .map(agent => normalizeId(agent.id))
    .filter((id): id is string => Boolean(id));
  return agentIds.find(id => id === 'main') ?? agentIds[0] ?? null;
};

const compareCardCursors = (left: WorkboardCardCursor, right: WorkboardCardCursor): number =>
  left.position - right.position ||
  left.createdAt - right.createdAt ||
  (left.id < right.id ? -1 : Number(left.id > right.id));

const readWorkboardCards = async (
  request: WorkboardRequest,
  { boardId, cardId }: { boardId?: string; cardId?: string } = {},
): Promise<GatewayListResult> => {
  // Retry only a read whose native revision changed. No page from the discarded read is reused.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const cards: WorkboardCard[] = [];
    const seen = new Set<string>();
    let firstPage: GatewayListResult | undefined;
    let after: WorkboardCardCursor | undefined;

    while (true) {
      const page = await request<GatewayListResult>('workboard.cards.list', {
        ...(boardId ? { boardId } : {}),
        ...(after ? { after } : {}),
      });
      if (!Array.isArray(page?.cards)) throw new Error(WorkboardErrorCode.INVALID_CARD_PAGE);
      const { nextCursor, revision } = page;
      const revisionMatchesScope =
        revision &&
        typeof revision.epoch === 'string' &&
        revision.epoch.length > 0 &&
        Number.isSafeInteger(revision.revision) &&
        revision.revision >= 0 &&
        revision.boardId === boardId &&
        revision.sessionKey === undefined;
      if (!revisionMatchesScope && (revision !== undefined || after || nextCursor !== undefined)) {
        throw new Error(WorkboardErrorCode.INVALID_CARD_PAGE);
      }
      if (
        firstPage &&
        (firstPage.revision?.epoch !== revision?.epoch ||
          firstPage.revision?.revision !== revision?.revision ||
          firstPage.revision?.references !== revision?.references)
      ) {
        break;
      }
      firstPage ??= page;

      for (const card of page.cards) {
        if (!card || typeof card.id !== 'string' || !card.id || seen.has(card.id)) {
          throw new Error(WorkboardErrorCode.INVALID_CARD_PAGE);
        }
        seen.add(card.id);
        cards.push(card);
      }
      if (
        nextCursor !== undefined &&
        (!nextCursor ||
          !Number.isFinite(nextCursor.position) ||
          !Number.isFinite(nextCursor.createdAt) ||
          typeof nextCursor.id !== 'string' ||
          (after && compareCardCursors(after, nextCursor) >= 0) ||
          !page.cards.some(card => compareCardCursors(card, nextCursor) === 0))
      ) {
        throw new Error(WorkboardErrorCode.INVALID_CARD_PAGE);
      }
      if (!nextCursor || (cardId && seen.has(cardId))) {
        // The store pages by position but presents cards in status order within each page.
        const orderedCards = cardId
          ? cards
          : cards.toSorted((left, right) =>
              WORKBOARD_STATUSES.indexOf(left.status) - WORKBOARD_STATUSES.indexOf(right.status) ||
              left.position - right.position ||
              left.createdAt - right.createdAt,
            );
        return { ...firstPage, cards: orderedCards };
      }
      after = nextCursor;
    }
  }
  throw new Error(WorkboardErrorCode.STALE_CARD_LIST);
};

const findWorkboardCard = async (
  request: WorkboardRequest,
  id: string,
): Promise<WorkboardCard> => {
  const { cards } = await readWorkboardCards(request, { cardId: id });
  const card = cards.find(candidate => candidate.id === id);
  if (!card) throw new Error('Workboard card is unavailable');
  return card;
};

export const registerOpenClawWorkboardHandlers = ({
  getRuntime,
}: WorkboardHandlerDependencies): void => {
  const run = async <T>(
    operation: (request: WorkboardRequest) => Promise<T>,
  ): Promise<WorkboardResult<T>> => {
    try {
      const runtime = getRuntime();
      const client = runtime?.getGatewayClient();
      if (!runtime || !client) throw new Error('Gateway client not connected');
      const generation = runtime.getGatewayClientGeneration();
      const assertCurrent = () => {
        if (
          runtime !== getRuntime() ||
          runtime.getGatewayClient() !== client ||
          runtime.getGatewayClientGeneration() !== generation
        ) {
          throw new Error('Gateway client not connected');
        }
      };
      const request: WorkboardRequest = async <Response>(
        method: string,
        params: unknown = {},
      ): Promise<Response> => {
        assertCurrent();
        const result = await client.request<Response>(method, params);
        assertCurrent();
        return result;
      };
      return { success: true, data: await operation(request) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Workboard operation failed',
      };
    }
  };
  const assignDefaultAgent = async (
    request: WorkboardRequest,
    card: WorkboardCard,
  ): Promise<WorkboardCard> => {
    if (card.agentId?.trim()) return card;
    const agentId = defaultAgentIdFromGateway(await request<GatewayAgentsResult>('agents.list'));
    if (!agentId) {
      throw new Error('No default execution agent is available for this Workboard card');
    }
    const result = await request<GatewayCardResult>('workboard.cards.update', {
      id: card.id,
      expectedUpdatedAt: card.updatedAt,
      patch: { agentId },
    });
    if (!result.card) throw new Error('Gateway returned no assigned Workboard card');
    return result.card;
  };
  const prepareDispatch = async (request: WorkboardRequest, boardId?: string): Promise<void> => {
    const { cards } = await readWorkboardCards(request, { boardId });
    const candidates = cards.filter(canStartWorkboardCard);
    for (const card of candidates) {
      const assigned = await assignDefaultAgent(request, card);
      const hasDependencies = assigned.metadata?.links?.some(
        link => link.type === 'parent' && link.targetCardId,
      );
      const scheduledAt = assigned.metadata?.automation?.scheduledAt;
      const hasSchedule = typeof scheduledAt === 'number' && scheduledAt > Date.now();
      if (assigned.status !== 'ready' && !hasDependencies && !hasSchedule) {
        // Dispatch promotes dependency/schedule-controlled cards itself. Plain todo/backlog
        // cards need an explicit ready transition before its scheduled-mode selection.
        await request<GatewayCardResult>('workboard.cards.move', {
          id: assigned.id,
          status: 'ready',
          position: assigned.position,
          expectedUpdatedAt: assigned.updatedAt,
        });
      }
    }
  };
  const resolveSession = async (
    request: WorkboardRequest,
    rawSessionKey: unknown,
  ): Promise<{ sessionKey: string; hasActiveRun?: boolean }> => {
    const sessionKey = normalizeOptionalString(rawSessionKey, 240);
    if (!sessionKey) throw new Error('Invalid Workboard session key');
    const normalized = sessionKey.toLowerCase();
    if (normalized === 'global' || normalized === 'unknown') {
      throw new Error('Workboard session link is ambiguous');
    }
    const result = await request<GatewaySessionsResult>('sessions.list', {
      search: sessionKey,
      archived: 'all',
      limit: 20,
      configuredAgentsOnly: false,
      includeGlobal: false,
      includeUnknown: false,
      includeDerivedTitles: false,
      includeLastMessage: false,
    });
    const candidates = (result.sessions ?? []).filter(row => {
      const candidate = typeof row.key === 'string' ? row.key.trim().toLowerCase() : '';
      return candidate === normalized || candidate.endsWith(`:${normalized}`);
    });
    const resolved = (row: GatewaySessionRow) => {
      const key = typeof row.key === 'string' ? row.key.trim() : '';
      return {
        sessionKey: key,
        ...(typeof row.hasActiveRun === 'boolean' ? { hasActiveRun: row.hasActiveRun } : {}),
      };
    };
    const exact = candidates.find(row => {
      const candidate = typeof row.key === 'string' ? row.key.trim().toLowerCase() : '';
      return candidate === normalized;
    });
    if (exact) return resolved(exact);
    const onlyCandidate = candidates.length === 1 ? candidates[0] : undefined;
    if (candidates.length > 1) throw new Error('Workboard session link is ambiguous');
    if (result.hasMore === true || (result.totalCount ?? 0) > (result.sessions?.length ?? 0)) {
      throw new Error('Workboard session could not be resolved from the current session page');
    }
    if (onlyCandidate) return resolved(onlyCandidate);
    throw new Error('Linked Workboard session is unavailable');
  };
  const resolveSessionKey = async (
    request: WorkboardRequest,
    rawSessionKey: unknown,
  ): Promise<string> => (await resolveSession(request, rawSessionKey)).sessionKey;

  ipcMain.handle(WorkboardIpc.GetSnapshot, () =>
    run<WorkboardSnapshot>(async request => {
      const { cards, boards, statuses } = await readWorkboardCards(request);
      const knownStatuses = Array.isArray(statuses) ? statuses.filter(isWorkboardStatus) : [];
      return {
        cards,
        boards: Array.isArray(boards) ? boards : [],
        statuses: knownStatuses.length > 0 ? knownStatuses : WORKBOARD_STATUSES,
      };
    }),
  );

  ipcMain.handle(WorkboardIpc.CreateCard, (_event, value: unknown) =>
    run<WorkboardCard>(async request => {
      const input = normalizeWorkboardCardInput(value);
      if (!input) throw new Error('Invalid Workboard card input');
      const result = await request<GatewayCardResult>('workboard.cards.create', input);
      if (!result.card) throw new Error('Gateway returned no Workboard card');
      return result.card;
    }),
  );

  ipcMain.handle(
    WorkboardIpc.UpdateCard,
    (_event, rawId: unknown, rawPatch: unknown, rawExpectedUpdatedAt: unknown) =>
      run<WorkboardCard>(async request => {
        const id = normalizeId(rawId);
        const patch = normalizeWorkboardCardPatch(rawPatch);
        if (
          !id ||
          !patch ||
          typeof rawExpectedUpdatedAt !== 'number' ||
          !Number.isFinite(rawExpectedUpdatedAt)
        ) {
          throw new Error('Invalid Workboard card update');
        }
        const result = await request<GatewayCardResult>('workboard.cards.update', {
          id,
          patch,
          expectedUpdatedAt: rawExpectedUpdatedAt,
        });
        if (!result.card) throw new Error('Gateway returned no Workboard card');
        return result.card;
      }),
  );

  ipcMain.handle(
    WorkboardIpc.MoveCard,
    (
      _event,
      rawId: unknown,
      rawStatus: unknown,
      rawPosition: unknown,
      rawExpectedUpdatedAt: unknown,
    ) =>
      run<WorkboardCard>(async request => {
        const id = normalizeId(rawId);
        if (
          !id ||
          !isWorkboardStatus(rawStatus) ||
          typeof rawPosition !== 'number' ||
          !Number.isFinite(rawPosition) ||
          typeof rawExpectedUpdatedAt !== 'number' ||
          !Number.isFinite(rawExpectedUpdatedAt)
        ) {
          throw new Error('Invalid Workboard card move');
        }
        const current = await findWorkboardCard(request, id);
        if (workboardCardHasLiveExecution(current)) {
          throw new Error(WorkboardErrorCode.ACTIVE_EXECUTION);
        }
        if (current.updatedAt !== rawExpectedUpdatedAt) {
          throw new Error(WorkboardErrorCode.STALE_CARD);
        }
        const result = await request<GatewayCardResult>('workboard.cards.move', {
          id,
          status: rawStatus,
          position: rawPosition,
          expectedUpdatedAt: rawExpectedUpdatedAt,
        });
        if (!result.card) throw new Error('Gateway returned no Workboard card');
        return result.card;
      }),
  );

  ipcMain.handle(WorkboardIpc.DeleteCard, (_event, rawId: unknown) =>
    run(async request => {
      const id = normalizeId(rawId);
      if (!id) throw new Error('Invalid Workboard card id');
      await request('workboard.cards.delete', { id });
    }),
  );

  ipcMain.handle(WorkboardIpc.ArchiveCard, (_event, rawId: unknown, rawArchived: unknown) =>
    run<WorkboardCard>(async request => {
      const id = normalizeId(rawId);
      if (!id || typeof rawArchived !== 'boolean') {
        throw new Error('Invalid Workboard archive request');
      }
      const result = await request<GatewayCardResult>('workboard.cards.archive', {
        id,
        archived: rawArchived,
      });
      if (!result.card) throw new Error('Gateway returned no Workboard card');
      return result.card;
    }),
  );

  ipcMain.handle(WorkboardIpc.CommentCard, (_event, rawId: unknown, rawBody: unknown) =>
    run<WorkboardCard>(async request => {
      const id = normalizeId(rawId);
      const body = normalizeOptionalString(rawBody, 2_000);
      if (!id || !body) throw new Error('Invalid Workboard comment');
      const result = await request<GatewayCardResult>('workboard.cards.comment', { id, body });
      if (!result.card) throw new Error('Gateway returned no Workboard card');
      return result.card;
    }),
  );

  ipcMain.handle(WorkboardIpc.StartCard, (_event, rawId: unknown) =>
    run<WorkboardStartResult>(async request => {
      const id = normalizeId(rawId);
      if (!id) throw new Error('Invalid Workboard card id');
      const currentCard = await findWorkboardCard(request, id);
      await assignDefaultAgent(request, currentCard);
      const result = await request<GatewayStartResult>('workboard.cards.start', { id });
      const sessionKey = normalizeOptionalString(result.sessionKey, 240);
      if (!result.card || !sessionKey) {
        throw new Error('Gateway returned no started Workboard execution');
      }
      return {
        card: result.card,
        sessionKey,
        ...(typeof result.runId === 'string' && result.runId.trim()
          ? { runId: result.runId.trim() }
          : {}),
      };
    }),
  );

  ipcMain.handle(WorkboardIpc.StopCard, (_event, rawId: unknown, rawExpectedExecution: unknown) =>
    run<WorkboardCard>(async request => {
      const id = normalizeId(rawId);
      if (!id) throw new Error('Invalid Workboard card id');
      const card = await findWorkboardCard(request, id);

      // A stale drawer can outlive completion; do not rewrite the completed card.
      if (!workboardCardHasLiveExecution(card)) return card;

      const linkedSessionKey = card.sessionKey?.trim() || card.execution?.sessionKey?.trim();
      const runId = card.runId?.trim() || card.execution?.runId?.trim();
      if (rawExpectedExecution !== undefined) {
        if (
          !rawExpectedExecution ||
          typeof rawExpectedExecution !== 'object' ||
          Array.isArray(rawExpectedExecution)
        ) {
          throw new Error('Invalid Workboard execution identity');
        }
        const expected = rawExpectedExecution as Record<string, unknown>;
        const expectedSessionKey = normalizeOptionalString(expected.sessionKey, 240);
        const expectedRunId = normalizeOptionalString(expected.runId, 256);
        if (expectedSessionKey === null || expectedRunId === null || !expectedSessionKey) {
          throw new Error('Invalid Workboard execution identity');
        }
        if (
          (expectedRunId || undefined) !== (runId || undefined) ||
          Boolean(expectedSessionKey) !== Boolean(linkedSessionKey) ||
          (linkedSessionKey &&
            expectedSessionKey &&
            linkedSessionKey.toLowerCase() !== expectedSessionKey.toLowerCase() &&
            (await resolveSessionKey(request, linkedSessionKey)).toLowerCase() !==
              expectedSessionKey.toLowerCase())
        ) {
          throw new Error('Workboard execution changed; refresh its session before stopping');
        }
      }
      let sessionAborted = false;
      let sessionAlreadyInactive = !linkedSessionKey;
      if (linkedSessionKey) {
        const session = await resolveSession(request, linkedSessionKey);
        sessionAlreadyInactive = session.hasActiveRun === false;
        if (!sessionAlreadyInactive) {
          const targeted = await request<GatewayChatAbortResult>('chat.abort', {
            sessionKey: session.sessionKey,
            ...(runId ? { runId } : {}),
          });
          sessionAborted = chatRunWasAborted(targeted);
          if (!sessionAborted) {
            sessionAlreadyInactive =
              (await resolveSession(request, session.sessionKey)).hasActiveRun === false;
          }
        }
      }
      if (!linkedSessionKey) {
        throw new Error('Workboard card has no live execution to stop');
      }
      if (!(sessionAborted || sessionAlreadyInactive)) {
        throw new Error('Gateway did not stop the linked Workboard execution');
      }

      // Terminal hooks and worker heartbeats may update the card while abort is in flight.
      // Reconcile only the execution we stopped, using the latest revision each time.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = await findWorkboardCard(request, id);
        const latestSessionKey = latest.sessionKey?.trim() || latest.execution?.sessionKey?.trim();
        const latestRunId = latest.runId?.trim() || latest.execution?.runId?.trim();
        // Gateway redacts claim tokens; owner and claim time also identify a replacement
        // claim acquired before the dispatcher has stored its new run ID.
        if (
          latestSessionKey !== linkedSessionKey ||
          latestRunId !== runId ||
          (latest.metadata?.claim &&
            (latest.metadata.claim.token !== card.metadata?.claim?.token ||
              latest.metadata.claim.ownerId !== card.metadata?.claim?.ownerId ||
              latest.metadata.claim.claimedAt !== card.metadata?.claim?.claimedAt))
        ) {
          throw new Error('Workboard execution changed; refresh its session before stopping');
        }
        const status =
          latest.status === 'done' || latest.status === 'review' ? latest.status : 'blocked';
        const execution =
          latest.execution?.status === 'running'
            ? { ...latest.execution, status: 'blocked' as const, updatedAt: Date.now() }
            : undefined;
        try {
          const updated = await request<GatewayCardResult>('workboard.cards.update', {
            id,
            expectedUpdatedAt: latest.updatedAt,
            patch: {
              status,
              metadata: { claim: null },
              ...(execution ? { execution } : {}),
            },
          });
          if (!updated.card) throw new Error('Gateway returned no stopped Workboard card');
          return updated.card;
        } catch (error) {
          if (
            attempt === 2 ||
            !(error instanceof Error) ||
            !error.message.includes('Card changed while you were editing.')
          )
            throw error;
        }
      }
      throw new Error('Workboard card kept changing while stopping');
    }),
  );

  ipcMain.handle(WorkboardIpc.ResolveSession, (_event, rawSessionKey: unknown) =>
    run<WorkboardSessionResolution>(async request => {
      return { sessionKey: await resolveSessionKey(request, rawSessionKey) };
    }),
  );

  ipcMain.handle(WorkboardIpc.Dispatch, (_event, rawBoardId: unknown) =>
    run<WorkboardDispatchSummary>(async request => {
      const boardId = normalizeOptionalString(rawBoardId, 80);
      if (
        boardId === null ||
        (boardId !== undefined && boardId !== '' && !isValidWorkboardBoardId(boardId))
      ) {
        throw new Error('Invalid Workboard board id');
      }
      await prepareDispatch(request, boardId || undefined);
      const result = await request<GatewayDispatchResult>(
        'workboard.cards.dispatch',
        boardId ? { boardId } : {},
      );
      return dispatchSummary(result);
    }),
  );
};
