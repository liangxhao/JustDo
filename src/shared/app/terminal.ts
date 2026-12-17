import type { AgentTerminalAction, AgentTerminalResult } from './agent-terminal.js';

export const TerminalChannel = {
  Start: 'terminal:start',
  Read: 'terminal:read',
  Write: 'terminal:write',
  Resize: 'terminal:resize',
  Close: 'terminal:close',
  Agent: 'terminal:agent',
} as const;

export interface TerminalSize { cols: number; rows: number }

export interface TerminalTicket {
  id: string;
  sessionId: string;
}

export interface TerminalOutput {
  text: string;
  exited: boolean;
  code: number | null;
}

export interface TerminalBridge {
  agent(sessionId: string, action: AgentTerminalAction): Promise<AgentTerminalResult>;
  start(sessionId: string): Promise<TerminalTicket | null>;
  read(ticket: TerminalTicket): Promise<TerminalOutput>;
  write(ticket: TerminalTicket, data: string): Promise<boolean>;
  resize(ticket: TerminalTicket, size: TerminalSize): Promise<boolean>;
  close(ticket: TerminalTicket): Promise<void>;
}
