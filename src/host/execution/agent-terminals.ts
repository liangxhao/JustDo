import { lstat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { PassThrough } from 'node:stream';

import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { TerminalController, type TerminalFrame, type TerminalInput, type WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy';
import Terminals from '@deepseek-ai/dsh-terminal';
import * as TerminalPanel from '@deepseek-ai/dsh-terminal-panel';
import * as TerminalTools from '@deepseek-ai/dsh-tool-terminal';
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol';
import Typert from '@deepseek-ai/dsh-typert-registry';

import type { AgentTerminalAction, AgentTerminalDescription, AgentTerminalFrame, AgentTerminalResult } from '../../shared/app/agent-terminal.js';
import type { ApproveWorkspace } from './workspace.js';

export const agentTerminalMutationTools = ['terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close'] as const;
const maxInputBytes = 64 * 1024;

export async function mountAgentTerminals(ctx: Context, sandbox: boolean, approve: ApproveWorkspace, timeoutMs: number) {
  const root = ctx.sandboxPolicy.workspaceRoot;
  if (!ctx.get('typert')) await ctx.plugin(Typert);
  const shell = process.platform === 'win32' ? {
    path: join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    name: 'Windows PowerShell', args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command',
      'if (Get-Module PSReadLine) { Set-PSReadLineOption -HistorySaveStyle SaveNothing }'],
  } : { path: '/bin/sh', name: 'Shell', args: ['-i'] };
  await ctx.plugin(TerminalController, {
    shell, shellCandidates: [], maxTerminals: 8, maxAgentTerminals: 4, maxCols: 500, maxRows: 200, scrollback: 1000,
    maxInputBytes, maxBufferedBytes: 2 * 1024 * 1024, disposeGraceMs: 1000,
    unattendedTimeoutMs: 0, activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000,
  });
  const scope = ctx.isolate('terminals');
  const terminalScope = sandbox ? scope : scope.isolate('sandboxPolicy');
  if (!sandbox) await terminalScope.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: root });
  await terminalScope.plugin(Terminals);
  await terminalScope.plugin(TerminalPanel, {
    idleSilenceMs: Math.min(3000, timeoutMs), timeoutMs, readUserTerminals: false,
  });
  await terminalScope.plugin(TerminalTools, { maxResultBytes: 64 * 1024 });
  const bridge = connectAgentTerminals(ctx);
  ctx.effect(() => () => bridge.sync(undefined, () => {}));

  async function guard(exec: ToolDispatchExecution, next: () => Promise<ToolExecutionResult>) {
    const name = agentTerminalMutationTools.find(tool => tool === exec.name);
    if (!name || !exec.agent) return next();
    const args = exec.arguments as { type?: string; cwd?: string; name?: string; sessionId?: string; text?: string; signal?: string;
      submit?: boolean; run_in_background?: boolean };
    const { agent, signal } = exec;
    const open = name === 'terminal_open';
    if (open && args?.type !== 'shell') throw new HarnessError('Use the shell terminal backend.', 'WORKSPACE_TERMINAL_UNAVAILABLE');
    const destination = open ? undefined : terminalScope.terminals.list(agent).find(item => item.sessionId === args.sessionId);
    if (!open && !destination) {
      throw new HarnessError('The terminal is no longer owned by the active Agent.', 'WORKSPACE_TERMINAL_UNAVAILABLE');
    }
    const label = destination?.name ? `${destination.name} (${destination.sessionId})` : destination?.sessionId;
    const enter = args.submit === false ? 'without Enter' : 'followed by Enter';
    const description = open ? `Open persistent terminal${args.name ? ' ' + JSON.stringify(args.name) : ''}`
      : name === 'terminal_send' ? `Send input to terminal ${label}, ${enter}\n${JSON.stringify(args.text ?? '')}`
      : name === 'terminal_signal' ? `Send ${args.signal} to terminal ${label}`
      : `Close terminal ${label}`;
    if (Buffer.byteLength(description) > maxInputBytes) throw new HarnessError('Terminal input is too large.', 'WORKSPACE_PREVIEW_LIMIT');
    const workspace = ctx.workingDirectory.get(agent.session);
    const directory = () => ctx.fs.resolve(args.cwd ?? '.', { cwd: workspace, signal });
    const target = open ? await directory() : undefined;
    const folder = target ? ctx.fs.processPath(target) : workspace;
    const identity = target && await directoryIdentity(folder);
    const allowed = await approve(relative(workspace, folder) || '.', description, signal, 'command', undefined, undefined, args.run_in_background);
    signal.throwIfAborted();
    if (!allowed) throw new HarnessError('Action declined. Wait for a new user request.', 'WORKSPACE_APPROVAL_DECLINED');
    if (target && (target.targetKey !== (await directory()).targetKey || identity !== await directoryIdentity(folder))) {
      throw new HarnessError('The working directory changed during approval.', 'WORKSPACE_PATH_CHANGED');
    }
    return next();
  }

  return { ...bridge, guard };
}

async function directoryIdentity(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new HarnessError('Choose an existing workspace directory.', 'WORKSPACE_PATH_DENIED');
  return `${info.dev}:${info.ino}`;
}

function projectFrame(frame: TerminalFrame): AgentTerminalFrame {
  switch (frame.type) {
    case 'snapshot':
      return { type: 'snapshot', screen: frame.screen, size: { cols: frame.info.cols, rows: frame.info.rows }, writable: frame.writable };
    case 'output': return { type: 'output', data: frame.data };
    case 'state': return { type: 'state', writable: frame.writable };
    case 'ack': return { type: 'ack', refusal: frame.refusal };
  }
}

interface Attachment {
  id: WebTerminalId;
  token: string;
  input: PassThrough;
  abort: AbortController;
  frames: AsyncIterator<TerminalFrame>;
  sequence: number;
  reading: boolean;
}

export function connectAgentTerminals(ctx: Context) {
  const service = ctx.get('terminalController');
  if (!service) throw new Error('Terminal controller unavailable');
  const controller = service;
  let owner: Agent | undefined;
  let roster: AbortController | undefined;
  let active: Attachment | undefined;

  function detach() {
    const attachment = active;
    active = undefined;
    if (!attachment) return;
    attachment.abort.abort();
    attachment.input.destroy();
    void attachment.frames.return?.().catch(() => {});
  }

  function sync(agent: Agent | undefined, publish: (items: AgentTerminalDescription[]) => void) {
    if (agent === owner) return;
    roster?.abort();
    detach();
    owner = agent;
    if (!agent) return;
    const current = new AbortController();
    roster = current;
    const watch = async () => {
      for await (const items of controller.watch(agent.id, current.signal)) {
        if (current.signal.aborted || owner !== agent) return;
        publish(items.filter(item => item.origin === 'agent').map(({ id, title, control, state, exitCode, agentReleased }) =>
          ({ id, title, control, state, exitCode, agentReleased })));
      }
    };
    void watch().catch(() => { if (!current.signal.aborted && owner === agent) publish([]); });
  }

  function watchDetached(agent: Agent, publish: (running: boolean) => void) {
    const abort = new AbortController();
    const observe = async () => {
      for await (const items of controller.watch(agent.id, abort.signal)) {
        if (abort.signal.aborted) return;
        publish(items.some(item => item.origin === 'agent' && item.state === 'running'));
      }
    };
    void observe().catch(() => {});
    return () => abort.abort();
  }

  async function dispatch(agent: Agent, action: AgentTerminalAction): Promise<AgentTerminalResult> {
    if (owner !== agent) return { type: 'closed' };
    const id = action.id as WebTerminalId;
    if (action.type === 'detach') {
      if (active?.id === id && active.token === action.attachment) detach();
      return { type: 'closed' };
    }
    if (!controller.list(agent.id).some(item => item.id === id && item.origin === 'agent')) return { type: 'closed' };
    switch (action.type) {
      case 'attach': {
        detach();
        const input = new PassThrough({ objectMode: true, highWaterMark: 16 });
        const abort = new AbortController();
        const { signal } = abort;
        const invocation: RemoteInvocation = {
          request: { namespace: 'terminal', method: 'attach', args: {} }, service: 'terminalController', signal,
          peer: { id: 'desktop' as PeerId, ctx: agent.ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
          uplink: <T>() => input as AsyncIterable<T>,
        };
        const invocationController = ctx.extend({ invocation }).get('terminalController');
        if (!invocationController) return { type: 'closed' };
        const frames = invocationController.attach(agent, id, signal)[Symbol.asyncIterator]();
        active = { id, token: action.attachment, input, abort, frames, sequence: 0, reading: false };
        return { type: 'accepted' };
      }
      case 'close':
        if (active?.id === id) detach();
        await controller.close(agent, id);
        return { type: 'closed' };
      case 'handBack': return { type: 'handBack', result: await controller.handBack(agent, id, action.confirmed) };
      default: {
        const attachment = active;
        if (!attachment || attachment.id !== id || attachment.token !== action.attachment) return { type: 'closed' };
        if (action.type === 'read') {
          if (attachment.reading) throw new Error('Terminal read already pending');
          attachment.reading = true;
          try {
            const next = await attachment.frames.next();
            if (next.done || active !== attachment) return { type: 'closed' };
            return { type: 'frame', frame: projectFrame(next.value) };
          } finally {
            attachment.reading = false;
          }
        }
        if (attachment.input.writableNeedDrain || !attachment.input.writable ||
            (action.type === 'write' && Buffer.byteLength(action.data) > maxInputBytes)) {
          throw new Error('Terminal input is unavailable');
        }
        const sequence = ++attachment.sequence;
        const command: TerminalInput = action.type === 'write'
          ? { type: 'write', sequence, data: action.data, typed: action.typed }
          : { type: 'resize', sequence, ...action.size };
        attachment.input.write(command);
        return { type: 'accepted' };
      }
    }
  }

  return { sync, watchDetached, dispatch };
}
