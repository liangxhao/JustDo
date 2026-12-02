import { appendSessionTranscriptMessageByIdentityStrict } from 'openclaw/plugin-sdk/session-transcript-runtime';

import {
  type AcpToolHistoryObservation,
  MAX_TOOL_HISTORY_ENTRY_BYTES,
  type RunToolProgressIdentity,
} from './run-tool-progress.js';

type NativeAppend = Parameters<typeof appendSessionTranscriptMessageByIdentityStrict>[0];
type NativeSource = NonNullable<NonNullable<NativeAppend['preparation']>['source']>;

const TOOL_NAMES = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'exec',
  think: 'think',
  fetch: 'fetch',
  switch_mode: 'switch_mode',
  other: 'tool',
} satisfies Record<AcpToolHistoryObservation['kind'], string>;

type RunToolHistoryParams = RunToolProgressIdentity & Pick<NativeAppend, 'storePath' | 'config'> & {
  agentId: string;
  source: NativeSource;
  tools: readonly AcpToolHistoryObservation[];
};

/** Persist adapter-reported terminal tools for the owning native display, outside model context. */
export async function appendRunToolHistory({ source, tools, ...target }: RunToolHistoryParams): Promise<void> {
  const first = tools[0];
  if (!first) return;
  try {
    const pairs = tools.map(tool => {
      const { toolCallId } = tool;
      const name = TOOL_NAMES[tool.kind];
      const input: unknown = JSON.parse(tool.input);
      return {
        tool,
        call: { type: 'toolCall', id: toolCallId, name, arguments: input, runId: target.runId },
        result: { type: 'toolResult', toolCallId, toolName: name, isError: tool.status === 'failed', runId: target.runId },
      };
    });
    const message = {
      role: 'custom',
      customType: 'acp-tool-activity',
      display: true,
      excludeFromContext: true,
      idempotencyKey: `${first.toolCallId}:history`,
      runId: target.runId,
      timestamp: first.timestamp,
      content: pairs.flatMap(({ call, result }) => [call, result]),
    };
    let remaining = MAX_TOOL_HISTORY_ENTRY_BYTES - Buffer.byteLength(JSON.stringify(message));
    if (remaining < 0) return;
    const fitMetadata = (field: 'title' | 'target', value?: string) => {
      if (value === undefined) return {};
      // One property adds its serialized key and value plus a separating comma.
      const bytes = Buffer.byteLength(JSON.stringify({ [field]: value })) - 1;
      if (bytes > remaining) return {};
      remaining -= bytes;
      return { [field]: value };
    };
    await appendSessionTranscriptMessageByIdentityStrict({
      ...target,
      updateMode: 'none',
      preparation: { source },
      message: {
        ...message,
        content: pairs.flatMap(({ tool, call, result }) => [
          { ...call, ...fitMetadata('title', tool.title), ...fitMetadata('target', tool.target) },
          result,
        ]),
      },
    });
  } catch {
    // Display-only history must never change the owning native execution.
  }
}
