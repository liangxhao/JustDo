import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import ScheduleService, { ScheduleId, type ScheduleCatalogEntry, type ScheduleTiming } from '@deepseek-ai/dsh-schedule';
import { SessionId } from '@deepseek-ai/dsh-session';
import Storage from '@deepseek-ai/dsh-storage';
import * as Domain from '@deepseek-ai/dsh-storage-domain';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as ScheduleTools from '@deepseek-ai/dsh-tool-schedule';

import { replaceFileSync } from '../../node/storage/replacement.js';
import { readScheduleResult } from './schedule-result.js';
import {
  Delivery, maxScheduleName, maxScheduleText, type ScheduleAction, type ScheduleDocument, type ScheduleDraft,
  type ScheduleRule,
} from '../../shared/cowork/schedules.js';

export async function mountHostStorage(ctx: Context) {
  await ctx.plugin(Storage);
  await ctx.plugin(JsonStorage, { root: resolve('storages') });
  await ctx.plugin(Domain, { backend: 'json' });
}

function timing({ at, rule }: ScheduleDraft): ScheduleTiming {
  const date = new Date(at);
  const instant = date.toISOString();
  const time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = date.toTimeString().slice(0, 8);
  const day = date.getDay() || 7;
  switch (rule.kind) {
    case 'daily': return { kind: 'daily', daily: { time, time_zone } };
    case 'weekdays': return { kind: 'weekly', weekly: { time, time_zone, weekdays: [1, 2, 3, 4, 5] } };
    case 'weekly': return { kind: 'weekly', weekly: { time, time_zone, weekdays: [day] } };
    case 'interval': return { kind: 'every', every_seconds: rule.minutes * 60 };
    case 'monthly': {
      const localDay = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('');
      return { kind: 'rrule',
        rrule: 'DTSTART;TZID=' + time_zone + ':' + localDay + 'T' + time.replaceAll(':', '') +
          '\nRRULE:FREQ=MONTHLY;BYMONTHDAY=' + date.getDate() };
    }
    case 'cron': return { kind: 'cron', cron: { expression: rule.expression, time_zone: rule.timeZone } };
    case 'rrule': return { kind: 'rrule', rrule: rule.expression };
    case 'once': return { kind: 'at', at: instant };
  }
}

function ruleOf(task: ScheduleCatalogEntry): ScheduleRule {
  switch (task.kind) {
    case 'every': return { kind: 'interval', minutes: task.everySeconds / 60 };
    case 'daily': return { kind: 'daily' };
    case 'weekly': return { kind: task.weekdays.join(',') === '1,2,3,4,5' ? 'weekdays' : 'weekly' };
    case 'cron': return { kind: 'cron', expression: task.expression, timeZone: task.timeZone };
    case 'rrule': return { kind: 'rrule', expression: task.rrule };
    default: return { kind: 'once' };
  }
}

export async function mountSchedules(ctx: Context, activation: {
  resolve(id: string): Promise<Agent>;
  create(id: string, cwd?: string, agentPreset?: string): Promise<void>;
  canRead(id: string): boolean;
  changed(): void;
}) {
  const pausedPath = resolve('schedule-paused.json');
  const receiptsPath = resolve('schedule-receipts.json');
  const runningPath = resolve('schedule-running');
  const reviewPath = resolve('schedule-review');
  let recovery = existsSync(runningPath) || existsSync(reviewPath);
  writeFileSync(runningPath, '', { flush: true });
  let disabled: string[] | undefined;
  try {
    const stored: unknown = JSON.parse(readFileSync(pausedPath, 'utf8'));
    if (Array.isArray(stored) && stored.every(id => typeof id === 'string')) disabled = stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const manual = new AsyncLocalStorage<{ pending: boolean }>();
  const admit = () => {
    if (recovery || (disabled && !manual.getStore()?.pending)) throw new Error('Automatic scheduling is paused');
  };
  ctx.on('schedule/resolve-agent', async id => {
    admit();
    return activation.resolve(id);
  }, { global: true });
  // Schedule borrows only create/resolveAgent from this seam. The app retains its
  // own session directory, identity checks and single native session per id.
  const controller: Pick<Context['sessionController'], 'create' | 'resolveAgent'> = {
    async create(request) {
      admit();
      if (!request.sessionId) throw new Error('Schedule did not reserve a conversation');
      await activation.create(request.sessionId, request.cwd, request.agentPreset);
      const agent = await activation.resolve(request.sessionId);
      return { sessionId: agent.session.id } as Awaited<ReturnType<Context['sessionController']['create']>>;
    },
    async resolveAgent(id) {
      return { agent: await activation.resolve(id) } as Awaited<ReturnType<Context['sessionController']['resolveAgent']>>;
    },
  };
  ctx.provide('sessionController', controller as Context['sessionController']);
  await ctx.plugin(ScheduleService);
  await ctx.plugin(ScheduleTools);
  ctx.on('schedule/changed', activation.changed, { global: true });
  ctx.on('tools/pre-execute', async (exec, next) => (exec.name === 'schedule_create' || exec.name === 'schedule_edit') && (disabled || recovery)
    ? { kind: 'deny', reason: 'Automatic scheduling is paused.' } : next(), { global: true });

  let receipts: { manual: string[]; removed: ScheduleDocument['results'] } = { manual: [], removed: [] };
  try {
    const saved = JSON.parse(readFileSync(receiptsPath, 'utf8')) as typeof receipts;
    receipts = { manual: saved.manual, removed: saved.removed.map(({ id, taskId, sessionId, name, at, status, unread, trigger }) =>
      ({ id, taskId, sessionId, name, at, status, unread, trigger })) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  function recordReceipts(next: typeof receipts) {
    writeFileSync(receiptsPath + '.tmp', JSON.stringify(next), { flush: true });
    replaceFileSync(receiptsPath + '.tmp', receiptsPath);
    receipts = next;
  }
  const pausedRecord = (ids: string[] | undefined) => {
    writeFileSync(pausedPath + '.tmp', JSON.stringify(ids ?? null), { flush: true });
    replaceFileSync(pausedPath + '.tmp', pausedPath);
    disabled = ids;
  };
  async function snapshot(): Promise<ScheduleDocument> {
    const rows = await ctx.schedule.catalog();
    const tasks = rows.map(task => {
      const { target } = task;
      const sessionId = target.kind === 'new' ? '' : target.sessionId;
      return {
        id: task.id, revision: task.updatedAt, name: task.title, text: task.prompt, at: Date.parse(task.scheduledAt),
        rule: ruleOf(task), sessionId, target: target.kind,
        enabled: task.status === 'active' || !!disabled?.includes(task.id), running: task.executionActive,
      };
    });
    const liveResults = (await Promise.all(rows.map(async task => {
      const history = await ctx.schedule.history({ id: task.id, limit: 100 });
      return 'records' in history ? history.records.map(item => ({
        id: task.id + ':' + item.messageId, taskId: task.id, sessionId: item.targetSessionId,
        name: task.title, at: Date.parse(item.deliveredAt),
        status: Delivery.Sent, unread: true,
        trigger: (receipts.manual.includes(item.messageId) ? 'manual' : 'schedule') as 'manual' | 'schedule',
      })) : [];
    }))).flat();
    const results = [...new Map([...receipts.removed, ...liveResults].map(row => [row.id, row])).values()]
      .sort((a, b) => b.at - a.at).slice(0, 300);
    return { autoEnabled: !disabled && !recovery, confirmationRequired: recovery || undefined, tasks, results };
  }
  async function dispatch(action: ScheduleAction, activeId: string) {
    if (action.type === 'save') {
      const { draft } = action;
      const title = draft.name.trim();
      const prompt = draft.text.trim();
      if (!title || title.length > maxScheduleName || !prompt || prompt.length > maxScheduleText) throw new Error('Invalid schedule');
      const target = draft.target === 'new' || draft.target === 'new_once' ? { kind: draft.target }
        : { kind: 'session' as const, sessionId: SessionId(draft.sessionId || activeId) };
      const existing = draft.id ? await ctx.schedule.view({ id: ScheduleId(draft.id) }) : undefined;
      if (existing && 'code' in existing) throw new Error('Unknown schedule');
      if (existing) {
        const changedTiming = Date.parse(existing.scheduledAt) !== draft.at ||
          JSON.stringify(ruleOf(existing)) !== JSON.stringify(draft.rule);
        const changedTarget = target.kind !== existing.target.kind ||
          (target.kind === 'session' && existing.target.kind === 'session' && target.sessionId !== existing.target.sessionId);
        const result = await ctx.schedule.edit({ id: existing.id, action: 'update', expectedUpdatedAt: draft.revision ?? null,
          patch: { title, prompt, active: !disabled && (draft.enabled ?? true), ...(changedTarget && { target }),
            ...(changedTiming && { timing: timing(draft) }) } });
        if ('code' in result) throw new Error(result.code);
        if (disabled) pausedRecord(draft.enabled === false ? disabled.filter(id => id !== existing.id) :
          [...new Set([...disabled, existing.id])]);
      } else {
        const saved = await ctx.schedule.create({ title, prompt, timing: timing(draft), target });
        if (draft.enabled === false || disabled) await ctx.schedule.edit({ id: saved.id, action: 'update', patch: { active: false } });
        if (disabled && draft.enabled !== false) pausedRecord([...disabled, saved.id]);
      }
    } else if (action.type === 'enable') {
      const result = await ctx.schedule.edit({ id: ScheduleId(action.id), action: 'update', patch: { active: !disabled && action.enabled } });
      if ('code' in result) throw new Error(result.code);
      if (disabled) pausedRecord(action.enabled ? [...new Set([...disabled, action.id])] : disabled.filter(id => id !== action.id));
    } else if (action.type === 'remove') {
      const history = (await snapshot()).results.filter(row => row.taskId === action.id);
      if (history.length) recordReceipts({ ...receipts, removed: [...receipts.removed, ...history]
        .sort((a, b) => b.at - a.at).slice(0, 300) });
      const result = await ctx.schedule.edit({ id: ScheduleId(action.id), action: 'delete' });
      if ('code' in result) throw new Error(result.code);
      if (disabled) pausedRecord(disabled.filter(id => id !== action.id));
    } else if (action.type === 'run') {
      const operation = { pending: true };
      const result = await manual.run(operation, () => ctx.schedule.run({ id: ScheduleId(action.id) }))
        .finally(() => { operation.pending = false; });
      if ('code' in result) throw new Error(result.code);
      if (result.lastDelivery) recordReceipts({ ...receipts,
        manual: [...new Set([...receipts.manual, result.lastDelivery.messageId])].slice(-1000) });
    } else if (action.type === 'auto') {
      if (action.enabled && recovery) {
        unlinkSync(reviewPath);
        recovery = false;
      }
      if (action.enabled && disabled) {
        const ids = disabled;
        pausedRecord(undefined);
        for (const id of ids) await ctx.schedule.edit({ id: ScheduleId(id), action: 'update', patch: { active: true } });
      } else if (!action.enabled && !disabled) {
        const ids = (await ctx.schedule.catalog()).filter(task => task.status === 'active').map(task => task.id);
        pausedRecord(ids);
        for (const id of ids) await ctx.schedule.edit({ id, action: 'update', patch: { active: false } });
      }
    }
    return snapshot();
  }
  async function result(taskId: string, id: string) {
    const prefix = taskId + ':';
    const history = await ctx.schedule.history({ id: ScheduleId(taskId), limit: 100 });
    const receipt = 'records' in history ? history.records.find(item => prefix + item.messageId === id) : undefined;
    const removed = !receipt && receipts.removed.find(item => item.taskId === taskId && item.id === id && item.id.startsWith(prefix));
    const sessionId = receipt?.targetSessionId ?? (removed ? removed.sessionId : undefined);
    // Retained receipts already store the exact task and delivery message pair.
    const messageId = receipt?.messageId ?? (removed ? removed.id.slice(prefix.length) : undefined);
    if (!sessionId || !messageId || !activation.canRead(sessionId)) return;
    const text = await readScheduleResult(ctx, sessionId, messageId);
    return activation.canRead(sessionId) ? text : undefined;
  }
  if (recovery) {
    if ((await ctx.schedule.catalog()).length) writeFileSync(reviewPath, '', { flush: true });
    else {
      recovery = false;
      if (existsSync(reviewPath)) unlinkSync(reviewPath);
    }
  }
  return { dispatch, result, markClosed: () => unlinkSync(runningPath) };
}
