import type { TerminalSize } from './terminal.js';

export interface AgentTerminalDescription {
  id: string;
  title: string;
  control: 'agent' | 'user';
  state: 'running' | 'exited' | 'failed';
  exitCode: number | null;
  agentReleased?: boolean;
}

export type AgentTerminalFrame =
  | { type: 'snapshot'; screen: string; size: TerminalSize; writable: boolean }
  | { type: 'output'; data: string }
  | { type: 'state'; writable: boolean }
  | { type: 'ack'; refusal?: 'read-only' | 'not-running' };

export type AgentTerminalAction =
  | { type: 'attach'; id: string; attachment: string }
  | { type: 'read'; id: string; attachment: string }
  | { type: 'detach'; id: string; attachment: string }
  | { type: 'write'; id: string; attachment: string; data: string; typed: boolean }
  | { type: 'resize'; id: string; attachment: string; size: TerminalSize }
  | { type: 'close'; id: string }
  | { type: 'handBack'; id: string; confirmed: boolean };

export type AgentTerminalResult =
  | { type: 'frame'; frame: AgentTerminalFrame }
  | { type: 'accepted' | 'closed' }
  | { type: 'handBack'; result: 'returned' | 'needs-confirmation' | 'unavailable' };

export interface AgentTerminalReply {
  requestId: number;
  accepted: boolean;
  agentTerminal?: AgentTerminalResult;
}

export function isAgentTerminalAction(value: unknown): value is AgentTerminalAction {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Partial<AgentTerminalAction>;
  const identity = (input: unknown) => typeof input === 'string' && /^[\w-]{1,128}$/.test(input);
  if (!identity(data.id)) return false;
  if (data.type === 'close') return true;
  if (data.type === 'handBack') return typeof data.confirmed === 'boolean';
  if (!('attachment' in data) || !identity(data.attachment)) return false;
  switch (data.type) {
    case 'attach':
    case 'read':
    case 'detach':
      return true;
    case 'write':
      return typeof data.data === 'string' && data.data.length > 0 && data.data.length <= 64 * 1024 &&
        typeof data.typed === 'boolean';
    case 'resize':
      return !!data.size && Number.isSafeInteger(data.size.cols) && data.size.cols >= 2 && data.size.cols <= 500 &&
        Number.isSafeInteger(data.size.rows) && data.size.rows >= 1 && data.size.rows <= 200;
    default:
      return false;
  }
}
