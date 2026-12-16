import { freemem, totalmem } from 'node:os';

export const GatewayMemoryEvent = {
  Spawn: 'spawn',
  FatalStderr: 'fatal-stderr',
  UnexpectedExit: 'unexpected-exit',
  SpawnError: 'spawn-error',
} as const;

type GatewayMemoryEvent = (typeof GatewayMemoryEvent)[keyof typeof GatewayMemoryEvent];

export type GatewayMemoryLogger = (
  event: GatewayMemoryEvent,
  exit?: { code: number | null; signal: NodeJS.Signals | null },
) => void;

export function isGatewayOutOfMemory(line: string): boolean {
  return /^FATAL ERROR: (?:.* )?Allocation failed - (?:JavaScript heap|process) out of memory\s*$/i.test(line);
}

export function logGatewayMemory(
  event: GatewayMemoryEvent,
  identity: { pid: number | null; processGeneration: number | null },
  exit?: Parameters<GatewayMemoryLogger>[1],
): void {
  if (process.platform !== 'win32') return;
  console.info(`[OpenClaw] gateway process memory ${JSON.stringify({
    event,
    ...identity,
    ...exit,
    hostPhysicalTotalBytes: totalmem(),
    hostPhysicalFreeBytes: freemem(),
  })}`);
}
