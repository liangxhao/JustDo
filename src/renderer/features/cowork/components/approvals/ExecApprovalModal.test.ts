// @vitest-environment jsdom

import {
  ApprovalDecision,
  ApprovalKind,
  type ApprovalRequest,
  ExecApprovalDecision,
} from '@shared/security/approvals';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import ExecApprovalModal, {
  resolveAllowedDecisions,
  resolveApprovalDeadline,
  resolveApprovalSource,
  resolveApprovalSummary,
} from './ExecApprovalModal';

const approval = (request: Record<string, unknown>): ApprovalRequest => ({
  id: 'approval-1',
  kind: ApprovalKind.Exec,
  request: {
    command: 'git status',
    sessionKey: 'agent:main:justdo:session-1',
    sessionId: 'native-session-1',
    ...request,
  },
  createdAtMs: 1,
  expiresAtMs: Date.now() + 60_000,
});

describe('scheduled task approval presentation', () => {
  const originalLanguage = i18nService.getLanguage();
  const cronExecutionSource = { jobId: 'report', jobConfigRevision: 'revision-1' };
  const scope = { kind: 'standing-grant', automation: '日报' };

  function showApproval(request: ApprovalRequest) {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(
      createElement(ExecApprovalModal, { approval: request, onExpire: () => {}, onResolve }),
    );
    return onResolve;
  }

  beforeEach(() => i18nService.setLanguage('zh', { persist: false }));
  afterEach(() => {
    cleanup();
    i18nService.setLanguage(originalLanguage, { persist: false });
  });

  it.each([
    { scope, description: '来自定时任务「日报」 git status' },
    { scope: null, description: '来自定时任务 git status' },
  ])('shows the scheduled run source and lets the user approve once', ({ scope, description }) => {
    const onResolve = showApproval(approval({ cronExecutionSource, scope }));

    expect(screen.getByRole('alertdialog', { name: '需要批准', description })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '仅本次允许' }));
    expect(onResolve).toHaveBeenCalledExactlyOnceWith(ApprovalDecision.AllowOnce);
  });

  it('keeps the ordinary command dialog when only the requested scope names an automation', () => {
    showApproval(approval({ scope }));

    expect(screen.getByRole('alertdialog', { name: '需要批准', description: 'git status' })).toBeTruthy();
    expect(screen.queryByText(/来自定时任务/)).toBeNull();
  });

  it('identifies a conversation request to change a scheduled task', () => {
    showApproval({
      id: 'task-change',
      kind: ApprovalKind.Plugin,
      createdAtMs: 1,
      expiresAtMs: Date.now() + 60_000,
      request: {
        pluginId: 'automation-permission',
        title: 'Allow scheduled task change?',
        description: 'Scheduled task action: add.',
      },
    });

    expect(screen.getByRole('alertdialog', { name: '批准定时任务操作？' })).toBeTruthy();
    expect(screen.queryByText(/来自定时任务/)).toBeNull();
  });
});

describe('resolveAllowedDecisions', () => {
  it('does not offer a session grant for an approval without Native incarnation identity', () => {
    expect(resolveAllowedDecisions(approval({ sessionId: undefined }))).not.toContain(
      ApprovalDecision.AllowForSession,
    );
  });
  it('treats an empty Gateway decision list as unspecified for compatibility', () => {
    expect(resolveAllowedDecisions(approval({ allowedDecisions: [] }))).toEqual([
      ApprovalDecision.AllowOnce,
      ApprovalDecision.AllowForSession,
      ApprovalDecision.Deny,
    ]);
  });

  it('never exposes the Gateway persistent allow-always decision', () => {
    expect(
      resolveAllowedDecisions(
        approval({
          allowedDecisions: [
            ExecApprovalDecision.AllowOnce,
            ExecApprovalDecision.AllowAlways,
            ExecApprovalDecision.Deny,
          ],
        }),
      ),
    ).not.toContain(ExecApprovalDecision.AllowAlways);
  });

  it('hides session approval when environment values are not bound', () => {
    expect(
      resolveAllowedDecisions(approval({ envKeys: ['TOKEN'], systemRunBinding: null })),
    ).not.toContain(ApprovalDecision.AllowForSession);
  });
});

it('identifies the actual delegated execution rather than substituting its source conversation', () => {
  expect(
    resolveApprovalSource(
      approval({
        agentId: 'worker',
        sessionKey: 'agent:worker:subagent:child',
        sessionId: 'native-child',
        runId: 'child-run',
        toolCallId: 'exec-call',
      }),
    ),
  ).toBe('worker · agent:worker:subagent:child · native-child · child-run · exec-call');
  expect(
    resolveApprovalSource({
      id: 'plugin',
      kind: ApprovalKind.Plugin,
      createdAtMs: 1,
      expiresAtMs: 2,
      request: {
        title: 'Permission',
        description: 'Write',
        agentId: 'worker',
        sessionKey: 'native-child-key',
        runId: 'native-run',
        toolCallId: 'plugin-call',
      },
    }),
  ).toBe('worker · native-child-key · native-run · plugin-call');
});

describe('resolveApprovalSummary', () => {
  it('shows the actual command without the working directory for exec approvals', () => {
    expect(
      resolveApprovalSummary(
        approval({
          command: 'git status --short',
          commandPreview: 'git status',
          cwd: 'E:/project',
        }),
      ),
    ).toBe('git status --short');
  });

  it('combines the file operation and target into one line', () => {
    const request: ApprovalRequest = {
      id: 'approval-2',
      kind: ApprovalKind.Plugin,
      request: {
        pluginId: 'example-plugin',
        title: 'Allow file changes?',
        description: 'C:/project/report.md',
        toolName: 'write',
      },
      createdAtMs: 1,
      expiresAtMs: Date.now() + 60_000,
    };

    expect(resolveApprovalSummary(request)).toBe('write C:/project/report.md');
  });

  it('shows reviewer-only plugin detail instead of a truncated description', () => {
    const request: ApprovalRequest = {
      id: 'approval-3',
      kind: ApprovalKind.Plugin,
      request: {
        pluginId: 'automation-permission',
        title: 'Allow scheduled task change?',
        description: '{"action":"add"}... [details truncated]',
        detail: '{\n  "action": "add",\n  "delivery": "private-channel"\n}',
        toolName: 'automations',
      },
      createdAtMs: 1,
      expiresAtMs: Date.now() + 60_000,
    };

    expect(resolveApprovalSummary(request)).toContain('"delivery": "private-channel"');
    expect(resolveApprovalSummary(request)).not.toContain('[details truncated]');
  });
});

describe('resolveApprovalDeadline', () => {
  it('does not expose a countdown or expire persistent approvals', () => {
    expect(resolveApprovalDeadline(Number.MAX_SAFE_INTEGER, Date.now())).toEqual({
      remainingSeconds: null,
      expired: false,
    });
  });

  it('keeps countdown behavior for finite approvals', () => {
    expect(resolveApprovalDeadline(61_000, 1_000)).toEqual({
      remainingSeconds: 60,
      expired: false,
    });
    expect(resolveApprovalDeadline(1_000, 1_000)).toEqual({
      remainingSeconds: 0,
      expired: true,
    });
  });
});
