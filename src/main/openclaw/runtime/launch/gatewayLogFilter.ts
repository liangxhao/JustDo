import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

type BufferedAgentStream = 'assistant' | 'item' | 'thinking';

type BufferedStreamState = {
  stream: BufferedAgentStream;
  tail: string | null;
};

type AgentEvent = {
  runId: string;
  stream: string;
};

const parseAgentEvent = (line: string): AgentEvent | null => {
  if (!line.includes('[ws] → event agent ')) return null;
  const runId = line.match(/\brun=([^\s]+)/)?.[1];
  const stream = line.match(/\bstream=([^\s]+)/)?.[1];
  return runId && stream ? { runId, stream } : null;
};

const getBufferedAgentStream = (stream: string): BufferedAgentStream | null => {
  if (stream === 'thinking' || stream === 'assistant' || stream === 'item') return stream;
  return null;
};

const STREAM_PREVIEW_CHARS = 80;
const MAX_BUFFERED_RUNS = 128;
const MAX_LOG_LINE_CHARS = 64 * 1024;
const OVERSIZED_PREFIX_CHARS = 256;
const OVERSIZED_LOG_LINE = '[GatewayLog] Oversized output line omitted.\n';

const summarizeStreamText = (line: string): string => {
  const textIndex = line.indexOf(' text=');
  if (textIndex < 0) return line;
  const newline = line.endsWith('\n') ? '\n' : '';
  const text = line.slice(textIndex + 6).replace(/\r?\n$/, '');
  let characters = 0;
  let preview = '';
  for (const character of text) {
    if (characters < STREAM_PREVIEW_CHARS) preview += character;
    characters += 1;
  }
  if (characters > STREAM_PREVIEW_CHARS) preview += '…';
  return `${line.slice(0, textIndex)} textChars=${characters} preview=${JSON.stringify(preview)}${newline}`;
};

const isDiscardedTransportEvent = (line: string): boolean =>
  line.includes('possibly sensitive key found:') ||
  line.includes('[plugins] loading ') ||
  (line.includes('[ws] → event chat ') && line.includes('dropIfSlow=true')) ||
  (line.includes('[ws] → event task ') && line.includes('dropIfSlow=true')) ||
  line.includes('[ws] → event tick ') ||
  line.includes('[ws] → event health ') ||
  /(?:^|\s)\[scheduler\] running event-loop-health\s*$/.test(line);

export class GatewayLogLines {
  private readonly decoder = new StringDecoder();
  private partialLine = '';
  private discardedPrefix?: string;

  constructor(private readonly onOversizedLine?: (prefix: string) => void) {}

  push(chunk: Buffer | string, emit: (line: string) => void): void {
    const text = typeof chunk === 'string' ? this.decoder.end() + chunk : this.decoder.write(chunk);
    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset);
      const end = newline === -1 ? text.length : newline + 1;
      if (this.discardedPrefix === undefined) {
        if (this.partialLine.length + end - offset > MAX_LOG_LINE_CHARS) {
          this.discardedPrefix = '';
          if (this.onOversizedLine) {
            const prefix = this.partialLine.slice(0, OVERSIZED_PREFIX_CHARS);
            const head = prefix + text.slice(offset, offset + OVERSIZED_PREFIX_CHARS - prefix.length);
            // Copy before retaining so a substring view cannot keep the decoded chunk alive.
            this.discardedPrefix = Buffer.from(head).toString();
          }
          this.partialLine = '';
          emit(OVERSIZED_LOG_LINE);
        } else {
          this.partialLine += text.slice(offset, end);
        }
      }
      if (newline !== -1) {
        if (this.discardedPrefix === undefined) this.emitPartialLine(emit);
        else {
          const prefix = this.discardedPrefix;
          this.discardedPrefix = undefined;
          this.onOversizedLine?.(prefix);
        }
      }
      offset = end;
    }
  }

  flush(emit: (line: string) => void): void {
    this.push('', emit);
    this.emitPartialLine(emit);
    this.discardedPrefix = undefined;
  }

  private emitPartialLine(emit: (line: string) => void): void {
    const line = this.partialLine;
    this.partialLine = '';
    if (line) emit(line);
  }
}

export class GatewayStdoutLogFilter {
  private readonly lines: GatewayLogLines;
  private readonly bufferedStreams = new Map<string, BufferedStreamState>();

  constructor(onOversizedLine?: (prefix: string) => void) {
    this.lines = new GatewayLogLines(onOversizedLine);
  }

  push(chunk: Buffer | string, emit: (line: string) => void): void {
    this.lines.push(chunk, line => this.processLine(line, emit));
  }

  flush(emit: (line: string) => void): void {
    this.lines.flush(line => this.processLine(line, emit));
    for (const { tail } of this.bufferedStreams.values()) {
      if (tail) emit(tail);
    }
    this.bufferedStreams.clear();
  }

  private processLine(line: string, emit: (line: string) => void): void {
    // OpenClaw normally disables colors when stdout is piped, but inherited
    // FORCE_COLOR settings can still insert ANSI sequences between tokens.
    // Classify and persist the visible text so terminal capabilities cannot
    // change which high-volume transport events the filter recognizes.
    const visibleLine = stripVTControlCharacters(line);
    if (isDiscardedTransportEvent(visibleLine)) return;

    const agentEvent = parseAgentEvent(visibleLine);
    if (!agentEvent) {
      emit(visibleLine);
      return;
    }

    const { runId, stream } = agentEvent;
    const bufferedStream = getBufferedAgentStream(stream);
    const activeState = this.bufferedStreams.get(runId);
    const outputLine = bufferedStream ? summarizeStreamText(visibleLine) : visibleLine;
    if (activeState && activeState.stream === bufferedStream) {
      activeState.tail = outputLine;
      return;
    }

    this.bufferedStreams.delete(runId);
    if (activeState?.tail) emit(activeState.tail);
    if (bufferedStream) this.rememberStream(runId, bufferedStream, emit);
    emit(outputLine);
  }

  private rememberStream(runId: string, stream: BufferedAgentStream, emit: (line: string) => void): void {
    // Interrupted runs can lack an end marker. Flush the oldest pending tail
    // instead of keeping an extra diagnostic record for each missing marker.
    const oldest = this.bufferedStreams.size === MAX_BUFFERED_RUNS
      ? this.bufferedStreams.entries().next().value
      : undefined;
    if (oldest) {
      const [oldestRun, { tail }] = oldest;
      this.bufferedStreams.delete(oldestRun);
      if (tail) emit(tail);
    }
    this.bufferedStreams.set(runId, { stream, tail: null });
  }
}
