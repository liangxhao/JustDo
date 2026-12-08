import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projectSessionExportAppReference } from '@/features/cowork/sessionExport/worker/appReference';
import type { AssistantTurn } from '@/libs/openclaw-chat/model/chat-transcript-state';
import { projectPersistedTimeline } from '@/libs/openclaw-chat/model/timeline/project-history-timeline';
import { projectTurnItems } from '@/libs/openclaw-chat/model/timeline/project-turn-items';
import { registerMcpAppAdapter } from '@/libs/openclaw-chat/pipeline/mcp-app-adapters';
import {
  decodeNativeAppReference,
  isNativeAppReference,
} from '@/libs/openclaw-chat/pipeline/native-app-reference';

import { mcpAppAdapter } from '../../../../plugins/extensions/drawio/browser/mcp-app-adapter';
import { DRAWIO_EDIT_TOOL, DRAWIO_UPDATE_KIND } from '../../../../plugins/extensions/drawio/contracts';
import { diagramUpdateReference } from '../../../../plugins/extensions/drawio/update-result';
import { isSessionExportAppReferenceCandidate } from '../../../../src/main/cowork/sessionExport/html/appReference';

let releaseAdapter: () => void;
beforeEach(() => {
  releaseAdapter = registerMcpAppAdapter(mcpAppAdapter);
});
afterEach(() => {
  releaseAdapter();
});

const result = () => ({
  role: 'toolResult',
  toolName: DRAWIO_EDIT_TOOL,
  toolCallId: 'call',
  content: [{ type: 'text', text: 'Updated' }],
  details: {
    diagramUpdate: {
      kind: DRAWIO_UPDATE_KIND,
      status: 'applied',
      diagramId: 'diagram-one',
      xml: '<mxGraphModel/>',
      title: 'Current diagram',
      operationId: 'operation',
      runId: 'run',
      toolCallId: 'call',
      baseContentStamp: 'old',
      contentStamp: 'new',
      source: {
        kind: 'desktop-native-admission',
        diagramId: 'diagram-one',
        serverName: 'drawio',
        toolName: 'open_editor',
        uiResourceUri: 'ui://drawio/editor',
        originViewId: 'mcp-app-original',
        sessionKey: 'agent:main:one',
        sessionId: 'physical',
        agentId: 'main',
      },
    },
  },
});

describe('confirmed current diagram projection', () => {
  it('admits a frozen reference without XML, and refuses copied or mismatched references', () => {
    const reference = decodeNativeAppReference(JSON.stringify(result()), DRAWIO_EDIT_TOOL, 'call')!;
    expect(isNativeAppReference(reference)).toBe(true);
    expect(Object.isFrozen(reference)).toBe(true);
    expect(reference).not.toHaveProperty('xml');
    expect(isNativeAppReference({ ...reference })).toBe(false);
    expect(decodeNativeAppReference(result(), 'other', 'call')).toBeUndefined();
    expect(decodeNativeAppReference(result(), DRAWIO_EDIT_TOOL, 'other')).toBeUndefined();
  });

  it('projects a real tool result as one compact reference in both live and persisted timelines', () => {
    const source = result();
    const persisted = projectPersistedTimeline([source]);
    expect(persisted.filter(item => item.kind === 'app-reference')).toHaveLength(1);
    expect(persisted.some(item => item.kind === 'mcp-app')).toBe(false);
    const turn = {
      runId: 'run',
      id: 'turn',
      status: 'final',
      items: [
        {
          type: 'tool',
          id: 'tool',
          name: DRAWIO_EDIT_TOOL,
          runId: 'run',
          toolCallId: 'call',
          status: 'completed',
          output: JSON.stringify(source),
          startedAt: 1,
          updatedAt: 2,
        },
      ],
    } as AssistantTurn;
    const live = projectTurnItems(turn);
    expect(live.filter(item => item.kind === 'app-reference')).toHaveLength(1);
    expect(live.some(item => item.kind === 'mcp-app')).toBe(false);
  });

  it('never projects failed, unconfirmed, or assistant-nested data as an editable reference', () => {
    const source = result();
    for (const bad of [
      { ...source, isError: true },
      { ...source, role: 'assistant' },
      {
        ...source,
        details: { diagramUpdate: { ...source.details.diagramUpdate, status: 'pending' } },
      },
    ]) {
      expect(projectPersistedTimeline([bad]).some(item => item.kind === 'app-reference')).toBe(
        false,
      );
    }
  });

  it('keeps the same compact reference after the native history drops custom details', () => {
    const source = result();
    const compact = diagramUpdateReference(source.details.diagramUpdate as never);
    const history = {
      ...source,
      details: undefined,
      content: [{ type: 'text', text: JSON.stringify(compact) }],
    };
    const reference = decodeNativeAppReference(history, DRAWIO_EDIT_TOOL, 'call')!;
    expect(reference.content.contentId).toBe('diagram-one');
    expect(JSON.stringify(reference)).not.toContain('<mxGraphModel');
    expect(
      projectPersistedTimeline([history]).filter(item => item.kind === 'app-reference'),
    ).toHaveLength(1);
    for (const bad of [
      { ...history, role: 'assistant' },
      { ...history, toolName: 'another_plugin_tool' },
      { ...history, toolCallId: 'different' },
      { ...history, isError: true },
      { ...history, runId: 'another-run' },
      { ...history, run_id: 'another-run' },
      { ...history, metadata: { runId: 'another-run' } },
      { ...history, __openclaw: { runId: 'another-run' } },
      { runId: 'another-run', message: history },
      { ...history, content: [{ type: 'text', text: `Example: ${JSON.stringify(compact)}` }] },
    ])
      expect(projectPersistedTimeline([bad]).some(item => item.kind === 'app-reference')).toBe(
        false,
      );
    expect(
      decodeNativeAppReference(history, DRAWIO_EDIT_TOOL, 'call', 'other-run'),
    ).toBeUndefined();
  });

  it('projects only shareable fields of an exact native App update from the exported transcript source', () => {
    const source = result();
    const receipt = source.details.diagramUpdate;
    const row = {
      ...source,
      details: undefined,
      content: [{ type: 'text', text: JSON.stringify(diagramUpdateReference(receipt as never)) }],
    };
    const scope = { sessionKey: receipt.source.sessionKey, sessionId: receipt.source.sessionId };
    expect(isSessionExportAppReferenceCandidate(row)).toBe(true);
    expect(projectSessionExportAppReference(row, scope)).toEqual({
      title: 'Current diagram', status: 'updated',
      appIdentity: { serverName: 'drawio', toolName: DRAWIO_EDIT_TOOL, uiResourceUri: 'ui://drawio/editor' },
    });
    expect(projectSessionExportAppReference(row, { ...scope, sessionId: 'old-incarnation' })).toBeNull();
    expect(projectSessionExportAppReference(row, { ...scope, sessionKey: 'agent:main:other' })).toBeNull();
    for (const unconfirmed of [
      { ...row, role: 'assistant' },
      { ...row, id: 'call', toolCallId: undefined },
      { ...row, display: false },
      { ...row, status: 'cancelled' },
      { ...row, metadata: { runId: 'another-run' } },
    ]) expect(projectSessionExportAppReference(unconfirmed, scope)).toBeNull();
  });
});
