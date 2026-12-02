import type { ToolItem } from '../chat-transcript-state';
import { asToolRecord } from './tool-message-adapter';

export const SESSIONS_YIELD_TOOL_NAME = 'sessions_yield';

export function isSessionsYieldTool(name: string): boolean {
  return name.trim().toLowerCase() === SESSIONS_YIELD_TOOL_NAME;
}

export function readYieldWithoutMessageWait(args: unknown): boolean | undefined {
  try {
    const input = asToolRecord(typeof args === 'string' ? JSON.parse(args) : args);
    return input ? !Object.prototype.hasOwnProperty.call(input, 'waitFor') : undefined;
  } catch {
    return undefined;
  }
}

function readYieldResult(output: string): Record<string, unknown> | null {
  const result = asToolRecord(JSON.parse(output));
  if (!Array.isArray(result?.content) || result.content.length !== 1) return result;
  if (result.status !== undefined || asToolRecord(result.details)?.status !== undefined) return result;
  // Codex's progress projection omits details and retains the tool's JSON text result.
  const block = asToolRecord(result.content[0]);
  return block?.type === 'text' && typeof block.text === 'string'
    ? asToolRecord(JSON.parse(block.text))
    : result;
}

export function isWaitingSessionsYield(tool: ToolItem | undefined): boolean {
  if (tool?.status !== 'completed' || !isSessionsYieldTool(tool.name) || !tool.output) return false;
  try {
    const result = asToolRecord(JSON.parse(tool.output));
    const status = asToolRecord(result?.details)?.status ?? result?.status;
    return status === 'yielded' || status === 'already_pending';
  } catch {
    return false;
  }
}

export function readSessionsYieldReceipt(output: string | null): ToolItem['yieldReceipt'] {
  if (!output) return;
  try {
    const result = readYieldResult(output);
    const details = asToolRecord(result?.details);
    const status = details?.status ?? result?.status;
    if (status !== 'yielded' && status !== 'already_pending') return;
    const children = details?.status != null ? details.pendingChildren : result?.pendingChildren;
    if (Array.isArray(children) && children.some(value => {
      const child = asToolRecord(value);
      return child?.wakeArmed === true && (child.state === 'running' || child.state === 'completing');
    })) return status === 'yielded' ? 'yielded-for-subtasks' : 'pending-subtasks';

    if (status === 'yielded') return 'yielded';
  } catch {
    return undefined;
  }
}

export function isSubtaskYield(
  tool: Pick<ToolItem, 'status' | 'name' | 'yieldReceipt' | 'yieldWithoutMessageWait'>,
  gatewayServer: unknown,
  yielded?: true,
): boolean {
  if (tool.status !== 'completed' || !isSessionsYieldTool(tool.name)) return false;
  if (tool.yieldReceipt === 'yielded-for-subtasks') return true;
  // An already_pending result refers to an earlier wait and does not pause this run.
  if (tool.yieldReceipt === 'pending-subtasks') return !yielded;
  // In this native version, success without a message wait requires a claimed
  // child completion. Later versions also accept other wake sources.
  const version = asToolRecord(gatewayServer)?.version;
  return tool.yieldReceipt === 'yielded' && tool.yieldWithoutMessageWait === true &&
    (version === '2026.10.7' || version === 'v2026.10.7');
}

export function hasToolResultPayload(tool: Pick<ToolItem, 'output' | 'error'>): boolean {
  return [tool.output, tool.error].some(value => {
    if (value === undefined) return false;
    const normalized = value.trim();
    return normalized.length > 0 && normalized !== '[]';
  });
}

export function inferSessionsYieldInput(name: string, output: string | null | undefined): unknown {
  if (!isSessionsYieldTool(name) || !output?.trim()) return undefined;
  try {
    const parsed = JSON.parse(output) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const message = (parsed as Record<string, unknown>).message;
    return typeof message === 'string' && message.trim() ? { message: message.trim() } : undefined;
  } catch {
    return undefined;
  }
}
