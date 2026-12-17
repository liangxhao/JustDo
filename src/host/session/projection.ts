import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import { BlockAssembler, type ContentBlock, type StreamChunk } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { Phase, type SessionView } from '../../shared/protocol.js';
import type { TurnChangesRef } from '../../shared/cowork/turn-changes.js';
import { diagramXml } from '../../../plugins/extensions/drawio/index.js';
import { isCompletionsProvider, responseRanges } from '../providers/model.js';
import { browserScreenshot } from './attachments.js';
import { toolArgumentDetails } from './tool-argument-details.js';
import { appResultIdentity, viewKey } from '../plugins/mcp-history.js';
import { historyPoints } from './history-points.js';
import { conversationContent, isConversationInput, recordAutomaticInputs } from './conversation-inputs.js';
import type { ChromeActivityProjection } from '../chrome/chrome-activity.js';

type Row = SessionView['messages'][number];

export function turnChangesUpdate(rows: readonly Row[], sessionId: string, reference: TurnChangesRef, visible: boolean) {
  const prefix = sessionId + ':' + reference.turn + ':';
  let index = rows.findLastIndex(row => row.id.startsWith(prefix) && row.turnChanges?.turn === reference.turn);
  if (index === -1 && visible)
    index = rows.findLastIndex(row => row.id.startsWith(prefix) && (row.role === 'assistant' || row.role === 'tool'));
  const row = rows[index];
  if (!row || (row.turnChanges && row.turnChanges.seq >= reference.seq)) return;
  return { index, row: { ...row, turnChanges: visible ? reference : undefined } };
}

type Step = { turn: number; step: number };
type Call = SessionEvent<'tool/call'>;
type Part = { order: number; timestamp: number; from: number; to: number; endedAt?: number };
type Trace = {
  ordinal: number;
  kind: string;
  text: string;
  finalText?: string;
  parts: Part[];
  callId?: string;
  argumentChars?: number;
};
type Attempt = Step & {
  id: string;
  revision: number;
  assembler: BlockAssembler;
  order: StreamOrder;
};

function key(step: Step, callId: string) {
  return [step.turn, step.step, callId].join(':');
}

// Completions can alternate two persistent indexes: R1, T1, R2, T2. DSH
// commits R1+R2 and T1+T2. Keep offsets into each block in arrival order.
class StreamOrder {
  private readonly traces = new Map<number, Trace>();
  private latest?: Part;
  private position = 0;
  private truncated = false;

  private observe(index: number, kind: string, time: number, text = '') {
    let trace = this.traces.get(index);
    if (!trace) {
      trace = { ordinal: this.traces.size, kind, text: '', parts: [] };
      this.traces.set(index, trace);
    }
    let part = trace.parts.at(-1);
    if (!part || (text && part !== this.latest)) {
      if (this.latest) this.latest.endedAt ??= time;
      part = { order: this.position++, timestamp: time, from: trace.text.length, to: trace.text.length };
      trace.parts.push(part);
      this.latest = part;
    }
    trace.text += text;
    part.to = trace.text.length;
    return trace;
  }

  push(chunk: StreamChunk, time: number) {
    switch (chunk.type) {
      case 'block-start':
        this.observe(chunk.index, chunk.blockType, time);
        break;
      case 'text-delta':
      case 'reasoning-delta':
        this.observe(chunk.index, chunk.type === 'text-delta' ? 'text' : 'reasoning', time, chunk.text);
        break;
      case 'tool-call-delta': {
        const trace = this.observe(chunk.index, 'tool-call', time);
        trace.callId = chunk.id || undefined;
        trace.argumentChars = (trace.argumentChars ?? 0) + chunk.argumentsDelta.length;
        break;
      }
      case 'block-end': {
        const trace = this.observe(chunk.index, chunk.block.type, time);
        trace.parts.at(-1)!.endedAt ??= time;
        if (chunk.block.type === 'tool-call') trace.callId = chunk.block.id;
        if (chunk.block.type === 'text' || chunk.block.type === 'reasoning') trace.finalText = chunk.block.text;
        break;
      }
      case 'finish': this.truncated = chunk.reason.kind === 'max-tokens'; break;
    }
  }

  static committed(scope: string, { data, time }: SessionEvent<'assistant/message'>) {
    const order = new StreamOrder();
    // Packed runs never cross indexes. Tool argument bytes can be large and
    // are intentionally not expanded or concatenated on a history read.
    for (const record of data.stream) {
      if (record.type === 'chunk') order.push(record.chunk, record.time);
      else if (record.type === 'tool-call-chunks') order.observe(record.index, 'tool-call', record.time0);
      else order.observe(record.index, record.type === 'text-chunks' ? 'text' : 'reasoning',
        record.time0, record.texts.join(''));
    }
    return order.rows(scope, data.message.content, isCompletionsProvider(data.message.source.provider),
      { time, interrupted: data.interrupted, model: data.message.source.model });
  }

  rows(scope: string, blocks: readonly ContentBlock[], publicReasoning: boolean,
    commit?: { time: number; interrupted?: true; model?: string }) {
    const items: { order: number; row: Row }[] = [];
    // Match DSH interruptedBlocks() and max-token truncation before aligning.
    // Keep original ordinals so dropping a proposal cannot renumber later rows.
    const traces = [...this.traces.values()].filter(trace => {
      if (commit?.interrupted) return (trace.kind === 'text' || trace.kind === 'reasoning') &&
        (trace.finalText ?? trace.text).trim().length > 0;
      return !this.truncated || trace.kind !== 'tool-call';
    });
    const aligned = traces.length === blocks.length && blocks.every((block, index) => traces[index].kind === block.type);
    let firstText = true;
    for (const [index, block] of blocks.entries()) {
      const trace = aligned ? traces[index] : undefined;
      const first = trace?.parts[0];
      const id = scope + ':' + (trace?.ordinal ?? index);
      if (block.type === 'tool-call') {
        // A streamed proposal is not evidence of dispatch.
        items.push({ order: first?.order ?? index, row: {
          id: id + ':tool', role: 'tool', text: '', phase: Phase.Preparing,
          model: commit?.model,
          timestamp: first?.timestamp ?? commit?.time, callId: commit ? block.id : trace?.callId,
          toolName: block.name || undefined, argumentChars: trace?.argumentChars ?? block.arguments.length,
        } });
        continue;
      }
      if (block.type !== 'text' && !(publicReasoning && block.type === 'reasoning')) continue;
      // Always slice the authoritative content. A block-end revision, removed
      // block, or incomplete delta sequence must never resurrect discarded text.
      const parts = trace?.text === block.text ? trace.parts : [{
        order: first?.order ?? index, timestamp: first?.timestamp ?? commit?.time,
        endedAt: trace?.parts.at(-1)?.endedAt, from: 0, to: block.text.length,
      }];
      const ranges = firstText && block.type === 'text' && publicReasoning
        ? responseRanges(block.text, !commit && !parts.at(-1)?.endedAt, blocks[0]?.type === 'reasoning')
        : [{ role: block.type === 'reasoning' ? 'thinking' as const : 'assistant' as const,
          from: 0, to: block.text.length }];
      if (block.type === 'text') firstText = false;
      for (const [position, part] of parts.entries()) {
        for (const range of ranges) {
          const text = block.text.slice(Math.max(range.from, part.from), Math.min(range.to, part.to));
          if (!text.trim()) continue;
          const endedAt = part.endedAt ?? commit?.time;
          const closed = endedAt !== undefined || ('closed' in range && range.closed);
          const incomplete = commit?.interrupted && trace?.finalText === undefined && position === parts.length - 1;
          const phase = incomplete ? Phase.Interrupted :
            closed ? Phase.Completed : Phase.Running;
          items.push({ order: part.order, row: {
            id: [id, position, range.role].join(':'), role: range.role, text, phase,
            timestamp: part.timestamp, model: commit?.model,
          } });
        }
      }
    }
    return items.sort((a, b) => a.order - b.order).map(item => item.row);
  }
}

export function resultPhase({ error, message }: SessionEvent<'tool/result'>['data']) {
  if (error?.code === 'TOOL_OUTCOME_UNKNOWN') return Phase.Unknown;
  if (error?.code === 'TOOL_NOT_STARTED') return Phase.Interrupted;
  if (error?.code === 'ABORTED' || error?.code === 'ABORTED_BEFORE_DISPATCH' ||
      error?.code === 'ASK_ABORTED') return Phase.Cancelled;
  return message.isError ? Phase.Failed : Phase.Completed;
}

// These tools have structured UI or an established search/export summary.
const specializedInputs = new Set(['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'apply_patch', 'pwsh', 'bash',
  'ask_user_question', 'skill', 'read_skill_file', 'load_skill', 'present']);

const boundedText = (value: unknown): value is string =>
  typeof value === 'string' && Buffer.byteLength(value) <= 65536 && !value.includes('\0');

function projectToolInput(call: Call['data'], includePreview: boolean, includeArgumentDetails: boolean):
  Pick<Row, 'args' | 'argumentDetails' | 'toolPreview'> {
  const specialized = specializedInputs.has(call.name);
  if ((!specialized && !includeArgumentDetails) || call.arguments.length > 800_000) return {};
  try {
    const input: unknown = JSON.parse(call.arguments);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    if (!specialized) return { argumentDetails: toolArgumentDetails(input as Record<string, unknown>) };
    const { file_path, path, workdir, pattern, include, questions, name, content, old_string, new_string, command,
      offset, limit, replace_all, description, timeoutMs, input: patch } = input as Record<string, unknown>;
    if (call.name === 'ask_user_question') {
      return Array.isArray(questions) ? { args: JSON.stringify({ questions }, [
        'questions', 'id', 'question', 'header', 'options', 'label', 'description', 'multi_select',
      ]) } : {};
    }
    if (call.name === 'skill' || call.name === 'read_skill_file' || call.name === 'load_skill') {
      const { file } = input as Record<string, unknown>;
      return typeof name === 'string' && name.length <= 512
        ? { args: JSON.stringify({ name, file: typeof file === 'string' && file.length <= 4096 ? file : undefined }) } : {};
    }
    if (call.name === 'present') {
      const { files } = input as Record<string, unknown>;
      return Array.isArray(files) && files.length <= 8 ? { args: JSON.stringify({ files }, ['files', 'path', 'description']) } : {};
    }
    if (call.name === 'apply_patch') return includePreview && boundedText(patch)
      ? { toolPreview: { kind: 'patch', content: patch } } : {};
    const shell = call.name === 'pwsh' || call.name === 'bash';
    const search = call.name === 'glob' || call.name === 'grep';
    const target = shell ? workdir ?? '.' : search ? path ?? '.' : file_path;
    if (typeof target !== 'string' || !target || target.length > 4096) return {};
    const args = JSON.stringify(shell ? {
      workdir, description: boundedText(description) ? description : undefined,
      timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined,
    } : search ? {
      path: typeof path === 'string' ? path : undefined, pattern: boundedText(pattern) ? pattern : undefined,
      include: boundedText(include) ? include : undefined,
    } : {
      file_path: target, offset: typeof offset === 'number' ? offset : undefined,
      limit: typeof limit === 'number' ? limit : undefined, replace_all: typeof replace_all === 'boolean' ? replace_all : undefined,
    });
    if (!includePreview) return { args };
    // Keep file bodies and commands out of generic history search and export.
    // The timeline preview uses only these bounded fields of the exact native call.
    if (call.name === 'write' && boundedText(content))
      return { args, toolPreview: { kind: 'write', path: target, content } };
    if (call.name === 'edit' && boundedText(old_string) && old_string && boundedText(new_string))
      return { args, toolPreview: { kind: 'edit', path: target, before: old_string, after: new_string } };
    if (shell && boundedText(command) && command.trim())
      return { args, toolPreview: { kind: 'command', path: target, command } };
    return { args };
  } catch {
    // Invalid arguments are reported separately by the execution result.
    return {};
  }
}

function completedPreview(preview: Row['toolPreview'], meta: unknown): Row['toolPreview'] {
  if (!preview || (preview.kind !== 'write' && preview.kind !== 'edit')) return preview;
  const { path, diffs } = (meta ?? {}) as { path?: unknown; diffs?: unknown };
  if (typeof path !== 'string' || path.length > 4096 || !Array.isArray(diffs) || !diffs.length || diffs.length > 40) return preview;
  let bytes = 0;
  const fragments: Array<{ before: string; after: string }> = [];
  for (const diff of diffs as Array<{ oldText?: unknown; newText?: unknown } | null>) {
    const before = diff?.oldText === null ? '' : diff?.oldText;
    const after = diff?.newText === null ? '' : diff?.newText;
    if (!boundedText(before) || !boundedText(after)) return preview;
    bytes += Buffer.byteLength(before) + Buffer.byteLength(after);
    if (bytes > 65536) return preview;
    fragments.push({ before, after });
  }
  return { ...preview, applied: { path, fragments } };
}

// Transient projection only. Live frames replace the current attempt's tail;
// on commit, exactly the same durable event reducer as a cold read takes over.
export class MessageProjection {
  private readonly rows: Row[];
  private readonly steering = new Set<string>();
  private readonly deliveries = new Set<string>();
  private readonly citedInputs = new Map<string, readonly ContentBlock[]>();
  private readonly tools = new Map<string, { index: number; call?: Call }>();
  private stream?: Attempt;

  constructor(private readonly sessionId: string, private readonly provider: string,
    private readonly workspaceTools: readonly string[], history: Row[] = [], private readonly parentId?: string,
    private readonly chromeActivity?: ChromeActivityProjection, private readonly includeLocalFiles = true,
    private readonly hasTurnChanges?: (seq: number) => boolean) {
    this.rows = history.slice();
  }

  fileMessage(events: readonly SessionEvent[], id: string, initialCwd: string | undefined) {
    let cwd = initialCwd;
    let index: number | undefined;
    let origin: string | undefined;
    let previousIndex = 0;
    for (const event of events) {
      if (event.type === 'workspace-root/change') cwd = event.data.host ? undefined : event.data.cwd;
      else {
        this.append(event);
        while (previousIndex < this.rows.length) {
          if (this.rows[previousIndex].id === id) {
            if (index !== undefined) return;
            index = previousIndex;
            origin = cwd;
          }
          previousIndex++;
        }
      }
    }
    const message = index === undefined ? undefined : this.rows[index];
    return message?.id === id && origin ? { message, cwd: origin } : undefined;
  }

  private scope(step: Step) {
    return [this.sessionId, step.turn, step.step].join(':');
  }

  snapshot() {
    return this.rows.slice();
  }

  recordTurnChanges(reference: TurnChangesRef, visible: boolean) {
    const update = turnChangesUpdate(this.rows, this.sessionId, reference, visible);
    if (!update) return false;
    this.rows[update.index] = update.row;
    return true;
  }

  frame(frame: AssistantStreamFrame): 'changed' | 'reset' | undefined {
    if (frame.type === 'start') {
      this.stream = {
        id: frame.attemptId, revision: frame.revision, turn: frame.turn, step: frame.step,
        assembler: new BlockAssembler(), order: new StreamOrder(),
      };
      return;
    }
    const stream = this.stream;
    if (!stream || frame.attemptId !== stream.id || frame.revision <= stream.revision) return;
    stream.revision = frame.revision;
    if (frame.type === 'end') {
      this.stream = undefined;
      if (frame.outcome.kind === 'abandoned' || frame.outcome.eventType === 'assistant/attempt') return 'reset';
      return;
    }
    const { chunk, time } = frame;
    if (chunk.type === 'finish' || chunk.type === 'usage') return;
    stream.assembler.push(chunk);
    stream.order.push(chunk, time);
    return 'changed';
  }

  streamingSnapshot() {
    const stream = this.stream;
    if (!stream) return;
    const tail = stream.order.rows(this.scope(stream), stream.assembler.blocks(), isCompletionsProvider(this.provider));
    return [...this.rows, ...tail];
  }

  append(event: SessionEvent, includeArgumentDetails = true) {
    if (this.chromeActivity?.append(event, this.rows.at(-1)?.id)) return true;
    if (event.type === 'workspace/changes') {
      return !!this.hasTurnChanges && this.recordTurnChanges({ seq: event.seq, turn: event.data.turn }, this.hasTurnChanges(event.seq));
    } else if (event.type === 'deliverables/presented') {
      const prefix = this.sessionId + ':' + event.data.turn + ':';
      const index = this.rows.findLastIndex(row => row.id.startsWith(prefix) && row.toolName === 'present' && row.callId === event.data.callId);
      if (index === -1) return false;
      const files = event.data.files
        .filter(file => file.path.length <= 4096)
        .map(file => ({ path: file.path, label: file.description?.slice(0, 512), kind: 'file' as const }));
      if (!files?.length) return false;
      const row = this.rows[index];
      this.rows[index] = { ...row, delivery: { files: [...row.delivery?.files ?? [], ...files] } };
    } else if (event.type === 'user/message') {
      const source = event.data.source;
      const delegated = this.parentId !== undefined && source.kind === 'agent-message' && source.form === 'relay' &&
        source.senderSessionId === this.parentId;
      if (!delegated && !isConversationInput(event, this.deliveries)) return false;
      // The official session-reference service replaces markup on the model
      // surface. The original inbox event is the source of the link in chat.
      const input = conversationContent(event, delegated ? event.data.content.slice(1) : this.citedInputs.get(event.data.id), this.includeLocalFiles);
      this.citedInputs.delete(event.data.id);
      if (input.text || input.attachments || input.goalRound !== undefined) this.rows.push({
        id: event.data.id, role: 'user', ...input, timestamp: event.time,
        ...(delegated && { delegated: true as const }),
        steering: this.steering.has(event.data.id) ? true : undefined,
      });
    } else if (event.type === 'agent/inbox/spliced') {
      recordAutomaticInputs(event, this.deliveries);
      for (const message of event.data.inserted) {
        if (message.source.kind === 'user' && message.content.some(block => block.type === 'text' && block.text.includes('](dsh-session:')))
          this.citedInputs.set(message.id, message.content);
      }
      if (event.data.target === 'next-step') {
        for (const message of event.data.inserted) if (message.source.kind === 'user') this.steering.add(message.id);
      }
      return false;
    } else if (event.type === 'assistant/message') {
      for (const row of StreamOrder.committed(this.scope(event.data), event)) {
        if (row.role === 'tool' && row.callId) {
          this.tools.set(key(event.data, row.callId), { index: this.rows.length });
        }
        this.rows.push(row);
      }
    } else if (event.type === 'tool/call') {
      const { callId, name } = event.data;
      const identity = key(event.data, callId);
      const index = this.tools.get(identity)?.index ?? this.rows.length;
      const proposal = this.rows[index];
      this.tools.set(identity, { index, call: event });
      this.rows[index] = {
        id: proposal?.id ?? this.scope(event.data) + ':call:' + event.seq,
        role: 'tool', text: '', timestamp: proposal?.timestamp ?? event.time, model: proposal?.model,
        toolName: name, callId, ...projectToolInput(event.data, this.workspaceTools.includes(name), includeArgumentDetails), phase: Phase.Running,
      };
    } else if (event.type === 'tool/result') {
      const { message, error } = event.data;
      const identity = key(event.data, message.toolCallId);
      const pending = this.tools.get(identity);
      if (!pending) return false;
      const { index, call } = pending;
      if (call && !event.sourceEventSeqs?.includes(call.seq)) return false;
      if (!call && error?.code !== 'TOOL_NOT_STARTED') return false;
      const text = message.content.map(block => block.type === 'text' ? block.text : '').join('');
      const view = call && !message.isError ? viewKey(event.data.meta) : undefined;
      const screenshot = browserScreenshot(event, call);
      const phase = resultPhase(event.data);
      const toolPreview = phase === Phase.Completed ? completedPreview(this.rows[index].toolPreview, event.data.meta) : undefined;
      const changed = toolPreview?.kind === 'edit' || toolPreview?.kind === 'write';
      this.rows[index] = {
        mcpView: view ? { key: view, seq: event.seq, resultId: appResultIdentity(event) } : undefined,
        ...this.rows[index], phase, argumentChars: undefined,
        toolPreview,
        ...(changed && { delivery: { files: [{ path: toolPreview.path, kind: 'change' }] } }),
        text: message.isError ? error?.code ?? '' : text, isError: message.isError,
        diagramXml: view ? undefined : diagramXml(call?.data.name, call?.data.arguments, message.isError),
        ...(screenshot && { browserScreenshot: { file: screenshot.file, seq: event.seq } }),
      };
      this.tools.delete(identity);
    } else return false;
    return true;
  }

  waiting(callId: string, waiting: boolean) {
    for (const { index, call } of this.tools.values()) {
      if (call?.data.callId !== callId) continue;
      this.rows[index] = { ...this.rows[index], phase: waiting ? Phase.Waiting : Phase.Running };
      break;
    }
    return this.snapshot();
  }

  finish() {
    // Scan all rows, including malformed duplicate call ids with no unique match.
    return this.rows.map(row => row.role === 'tool' &&
      (row.phase === Phase.Preparing || row.phase === Phase.Running || row.phase === Phase.Waiting)
      ? { ...row, phase: Phase.Unknown, argumentChars: undefined, toolPreview: undefined } : row);
  }
}

export function project(sessionId: string, events: readonly SessionEvent[], workspaceTools: readonly string[] = [],
  { includeArgumentDetails = true, includeLocalFiles = true, chromeActivity, hasTurnChanges }: {
    includeArgumentDetails?: boolean; includeLocalFiles?: boolean; chromeActivity?: ChromeActivityProjection;
    hasTurnChanges?: (seq: number) => boolean;
  } = {}) {
  const projection = new MessageProjection(sessionId, '', workspaceTools, [], undefined, chromeActivity, includeLocalFiles, hasTurnChanges);
  for (const event of events) projection.append(event, includeArgumentDetails);
  const points = historyPoints(events);
  return projection.finish().map(row => row.role === 'user' ? {
    ...row,
    ...(points?.replies.has(row.id) && { canFork: true as const }),
    ...(points?.edit?.messageId === row.id && { canEdit: true as const }),
  } : row);
}
