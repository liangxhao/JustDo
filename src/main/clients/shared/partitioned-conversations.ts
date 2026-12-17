import { relative } from 'node:path';

import { sameConversationBinding, type ExternalConversationBinding, type ExternalConversationCommand, type ExternalConversationReply,
  type ExternalConversationSource, type ExternalThread } from '../../../shared/external-conversations.js';
import { PermissionMode, Status } from '../../../shared/protocol.js';
import type { NativeSessionReader } from './native-session-reader.js';
import { productSessionId, type ProductSessionCatalog, type ProductSessionRecord } from './product-session-catalog.js';

type ActiveBinding = Extract<ExternalConversationBinding, { generation: string }>;
type Failure = Extract<ExternalConversationReply, { ok: false }>['code'];
type ProfileSource = Pick<ProductSessionCatalog, 'get' | 'list'>;

const fail = (code: Failure): ExternalConversationReply => ({ ok: false, code });

function selectable(row: ProductSessionRecord): boolean {
  return row.hasMessages && !row.archived;
}

function uniqueRows(rows: ProductSessionRecord[], source: ExternalConversationSource): ProductSessionRecord[] {
  const unique = new Map<string, ProductSessionRecord | undefined>();
  for (const row of rows) {
    if (row.source !== source) continue;
    unique.set(row.id, unique.has(row.id) ? undefined : row);
  }
  return [...unique.values()].filter((row): row is ProductSessionRecord => !!row);
}

function archivedThread(row: ProductSessionRecord): ExternalThread {
  return { id: row.id, source: row.source, title: row.title, createdAt: row.createdAt ?? row.updatedAt, updatedAt: row.updatedAt,
    cwd: row.externalWorkspace, model: row.externalModel ?? '', status: row.pending ? Status.Unknown : Status.Ready,
    hasMessages: true, permissionMode: PermissionMode.ReadOnly, binding: { scope: row.scope, readOnly: true } };
}

/** Route authenticated app-server requests without exporting product scopes or archived credentials. */
export function partitionedConversations(options: {
  catalog: ProfileSource;
  native(): Pick<NativeSessionReader, 'read' | 'preview'>;
  binding(scope?: string): ActiveBinding | undefined;
  configuredScope(): string | undefined;
  open(scope: string, allowReplacement: boolean): Promise<ActiveBinding | undefined>;
  replacement?(owner: ActiveBinding): boolean;
  replacementModel?(scope: string, requested: string): Promise<string | undefined>;
  command(command: ExternalConversationCommand, owner: ActiveBinding): Promise<ExternalConversationReply>;
}) {
  function scopedBinding(scope: string) {
    const owner = options.binding(scope);
    return owner?.scope === scope ? owner : undefined;
  }

  async function command(command: ExternalConversationCommand): Promise<ExternalConversationReply> {
    const { action, source, binding: expected } = command;
    const active = options.binding();
    const currentScope = active?.scope ?? options.configuredScope();
    const sameActive = () => sameConversationBinding(active, options.binding()) &&
      currentScope === (options.binding()?.scope ?? options.configuredScope());
    const isCurrent = (owner: ActiveBinding) => sameConversationBinding(owner, scopedBinding(owner.scope));

    if (action.kind === 'disconnect') {
      if (expected) {
        return 'generation' in expected && isCurrent(expected) ? live(expected) : { ok: true };
      }
      return active ? live(active) : { ok: true };
    }
    if (action.kind === 'create') {
      if (!active) return fail('unavailable');
      return live(active);
    }
    if (action.kind === 'list') {
      const result = active ? await live(active) : { ok: true as const, threads: [] };
      if (!result.ok) return result;
      const previous = uniqueRows(await options.catalog.list(currentScope), source).filter(selectable);
      if (!sameActive()) return fail('unavailable');
      const threads = new Map((result.threads ?? []).map(thread => [thread.id, thread]));
      const byScope = new Map<string, ProductSessionRecord[]>();
      for (const row of previous) {
        if (threads.has(row.id)) continue;
        const rows = byScope.get(row.scope) ?? [];
        rows.push(row);
        byScope.set(row.scope, rows);
      }
      for (const group of await Promise.all([...byScope].map(async ([scope, rows]) => {
        const owner = scopedBinding(scope);
        if (!owner) return rows.map(archivedThread);
        const current = await live(owner);
        if (!current.ok || !isCurrent(owner)) return rows.map(archivedThread);
        const liveThreads = new Map((current.threads ?? []).filter(thread => thread.source === source).map(thread => [thread.id, thread]));
        return rows.map(row => liveThreads.get(row.id) ?? archivedThread(row));
      }))) {
        for (const thread of group) threads.set(thread.id, thread);
      }
      if (!sameActive()) return fail('unavailable');
      return { ok: true, threads: [...threads.values()] };
    }

    const read = action.kind === 'read' || action.kind === 'resume' || action.kind === 'preview';
    if (active && (!expected || expected.scope === active.scope)) {
      if (!read && expected && !sameConversationBinding(expected, active)) return fail('profile-inactive');
      const result = await live(active);
      if (read && !sameActive()) return fail('unavailable');
      // Busy or uncertain state in the owning process cannot be replaced by an older disk view.
      if (result.ok || result.code !== 'not-found' || expected) return result;
    } else if (expected?.scope === currentScope) {
      return fail('unavailable');
    }

    if (!productSessionId.test(action.sessionId)) return fail('not-found');
    const alternate = expected && scopedBinding(expected.scope);
    if (alternate) {
      if (!read && !sameConversationBinding(expected, alternate)) return fail('profile-inactive');
      const result = await live(alternate);
      if (read && !isCurrent(alternate)) return fail('unavailable');
      if (result.ok || result.code !== 'profile-inactive' || !read || !options.replacement?.(alternate)) return result;
    }

    const row = expected ? await options.catalog.get({ ...expected, source, id: action.sessionId }) :
      uniqueRows(await options.catalog.list(currentScope), source).find(item => item.id === action.sessionId);
    if (!row || row.archived) return fail('not-found');
    if (!sameActive() || row.scope === currentScope) return fail('unavailable');
    if (!read) return fail('profile-inactive');

    let owner = scopedBinding(row.scope);
    if (!owner && action.kind === 'resume')
      owner = await options.open(row.scope, !!(action.model || row.replacementModel)).catch(() => undefined);
    if (owner && owner !== alternate) {
      if (owner.scope !== row.scope || !isCurrent(owner)) return fail('unavailable');
      const result = await live(owner);
      if (!isCurrent(owner)) return fail('unavailable');
      if (result.ok || result.code !== 'profile-inactive' || !options.replacement?.(owner)) return result;
    }
    if (!selectable(row)) return fail('not-found');
    if (action.kind === 'resume' && source === 'external') return fail('profile-inactive');

    async function current() {
      const liveOwner = scopedBinding(row!.scope);
      if (!sameActive() || liveOwner && !options.replacement?.(liveOwner)) return false;
      const selected = await options.catalog.get(row!);
      const currentOwner = scopedBinding(row!.scope);
      return Boolean(selected && selectable(selected) && selected.updatedAt === row!.updatedAt && selected.pending === row!.pending &&
        selected.replacementRevision === row!.replacementRevision && sameActive() && sameConversationBinding(liveOwner, currentOwner));
    }

    try {
      if (action.kind === 'preview') {
        const preview = await options.native().preview(row.home, row.id, action.messageId, action.index, 'none');
        if (!preview || source === 'chrome' && !preview.mediaType.startsWith('image/') || !await current()) return fail('not-found');
        return { ok: true, preview };
      }
      const history = await options.native().read(row.home, row.id, 'none', source === 'chrome');
      if (!history?.thread.hasMessages || history.thread.id !== row.id || !await current()) return fail('not-found');
      const thread = { ...archivedThread(row), cwd: history.thread.cwd, model: row.externalModel ?? history.thread.model ?? '' };
      if (action.kind === 'resume') {
        if (action.cwd !== undefined && (!thread.cwd || relative(action.cwd, thread.cwd))) return fail('workspace-unavailable');
        if (action.model !== undefined && action.model !== thread.model) return fail('profile-inactive');
      }
      const receipt = row.lastTurn;
      // Require both the Host's stored exact terminal and the same native turn's authoritative transcript.
      if (receipt && history.view.messages.some(message => message.role === 'user' && message.id === receipt.runId))
        thread.lastTurn = receipt;
      return { ok: true, thread, view: { sessionId: row.id, status: thread.status, messages: history.view.messages,
        chromeActivity: history.view.chromeActivity } };
    } catch { return fail('unavailable'); }

    async function live(owner: ActiveBinding): Promise<ExternalConversationReply> {
      let input = action;
      if (action.kind === 'resume' && action.model !== undefined && options.replacement?.(owner)) {
        const model = await options.replacementModel?.(owner.scope, action.model);
        if (!model) return fail('model-unavailable');
        input = { ...action, model };
      }
      const result = await options.command({ ...command, action: input, binding: owner }, owner);
      if (!result.ok) return result;
      return { ...result,
        ...(result.thread && { thread: { ...result.thread, binding: owner } }),
        ...(result.threads && { threads: result.threads.map(thread => ({ ...thread, binding: owner })) }),
      };
    }
  }

  return { command };
}
