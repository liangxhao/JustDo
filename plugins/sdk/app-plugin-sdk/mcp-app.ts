/** Optional presentation capability for MCP Apps that share the desktop header. */
export const McpUiSharedHeader = 'ui/shared-header';
/** Presentation hint only. The desktop decides which requests are permitted. */
export const McpUiReadOnly = 'ui/view-read-only';
/** File selected by the user and bound to the current App view. */
export const OpenedFileMethod = 'ui/read-opened-file';

export const mcpAppHeaderCapability = Object.freeze({ version: 1 });

export interface McpAppSharedHeaderLayout {
  height: number;
  left: number;
  right: number;
}

export interface McpAppOpenedFileCapability {
  version: 1;
  name: string;
  byteLength: number;
  maxChunkBytes: number;
}

export interface McpAppOpenedFileRead {
  offset: number;
  length: number;
}

export interface McpAppOpenedFileReadResult {
  bytes: Uint8Array;
}

export function readMcpAppSharedHeader(context: Record<string, unknown> | undefined): McpAppSharedHeaderLayout | undefined {
  const value = context?.[McpUiSharedHeader];
  if (!value || typeof value !== 'object') return;
  const { height, left, right } = value as Partial<McpAppSharedHeaderLayout>;
  if (typeof height !== 'number' || !Number.isFinite(height) || height < 32 || height > 64 ||
      typeof left !== 'number' || !Number.isFinite(left) || left < 0 || left > 4096 ||
      typeof right !== 'number' || !Number.isFinite(right) || right < 0 || right > 4096) return;
  return { height, left, right };
}

export function isMcpAppReadOnly(context: Record<string, unknown> | undefined): boolean {
  return context?.[McpUiReadOnly] === true;
}
