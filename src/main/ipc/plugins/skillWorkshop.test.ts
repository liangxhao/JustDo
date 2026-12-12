import { beforeEach, expect, test, vi } from 'vitest';

import { type SkillWorkshopDraftPreview, SkillWorkshopIpc } from '../../../shared/plugins/skillWorkshop';
import { SkillWorkshopService } from '../../plugins/skills/skillWorkshopService';
import { registerSkillWorkshopHandlers } from './skillWorkshop';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) },
}));
beforeEach(() => handlers.clear());

test('existing Workshop IPC operations reach only their supported native method', async () => {
  const change = { id: 'c1', agentId: 'main', skillName: 'release', action: 'archive',
    actor: 'user', summary: '', createdAtMs: 1 };
  const request = vi.fn(async (method: string) => {
    if (method.endsWith('.list')) return { agentId: 'main', root: '/native', mode: 'off', skills: [], archived: [] };
    if (method.endsWith('.changes')) return { changes: [] };
    if (method.endsWith('.read')) return { name: 'release', filePath: 'SKILL.md', content: 'Full content', files: ['SKILL.md'] };
    return { change: { ...change, action: method.endsWith('.restore') ? 'restore' : 'archive' } };
  });
  registerSkillWorkshopHandlers(new SkillWorkshopService(request as never));
  const inputs = [
    [SkillWorkshopIpc.List, 'main'],
    [SkillWorkshopIpc.Changes, { agentId: 'main' }],
    [SkillWorkshopIpc.Read, { agentId: 'main', name: 'release' }],
    [SkillWorkshopIpc.Archive, { agentId: 'main', name: 'release' }],
    [SkillWorkshopIpc.Restore, { agentId: 'main', name: 'release', versionId: 'saved' }],
  ] as const;
  for (const [channel, input] of inputs)
    await expect(handlers.get(channel)!({}, input)).resolves.toMatchObject({ success: true });
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'skills.workshop.list', 'skills.workshop.changes', 'skills.workshop.read',
    'skills.workshop.archive', 'skills.workshop.restore',
  ]);
  expect(handlers.size).toBe(8);
});

test('draft IPC previews one file at a time and forwards confirmation with only its native identity', async () => {
  const selection = { agentId: 'main', name: 'release', draftId: 'release-12345678' };
  const files = ['SKILL.md', 'references/example.md'];
  const request = vi.fn(async (method: string, params?: unknown) => {
    if (method.endsWith('.list')) return {
      agentId: 'main', root: '/native', mode: 'off', skills: [], archived: [],
      drafts: [{ id: selection.draftId, skillName: 'release', summary: '', createdAtMs: 1 }],
    };
    if (method.endsWith('.read')) return {
      name: 'release', filePath: (params as { filePath: string }).filePath, content: 'Draft', files,
    };
    return { changes: [] };
  });
  registerSkillWorkshopHandlers(new SkillWorkshopService(request as never));

  const preview = await handlers.get(SkillWorkshopIpc.PreviewDraft)!({}, selection);
  expect(preview).toMatchObject({ success: true, value: {
    context: { live: false, files }, filePath: 'SKILL.md', content: 'Draft', before: null,
  } });
  const { value: { fingerprint, context } } = preview as { value: SkillWorkshopDraftPreview };
  const supportInput = { ...selection, filePath: 'references/example.md' };
  request.mockClear();
  await expect(handlers.get(SkillWorkshopIpc.PreviewDraft)!({}, { ...supportInput, context }))
    .resolves.toMatchObject({ success: true, value: { filePath: supportInput.filePath, context } });
  expect(request).toHaveBeenCalledExactlyOnceWith('skills.workshop.read', supportInput);
  await expect(handlers.get(SkillWorkshopIpc.ApplyDraft)!({}, {
    ...selection, files: [{ filePath: 'SKILL.md', fingerprint }],
  }))
    .resolves.toEqual({ success: true, value: [] });
  expect(request).toHaveBeenLastCalledWith('skills.workshop.applyDraft', selection);
  await expect(handlers.get(SkillWorkshopIpc.DiscardDraft)!({}, selection))
    .resolves.toEqual({ success: true, value: [] });
  expect(request).toHaveBeenLastCalledWith('skills.workshop.discardDraft', selection);
});

test.each([SkillWorkshopIpc.PreviewDraft, SkillWorkshopIpc.ApplyDraft, SkillWorkshopIpc.DiscardDraft])(
  '%s rejects a foreign agent or unsafe draft identity before using the Gateway', async channel => {
    const request = vi.fn();
    registerSkillWorkshopHandlers(new SkillWorkshopService(request));
    await expect(handlers.get(channel)!({}, { agentId: 'other', name: 'release', draftId: 'release-12345678' }))
      .resolves.toEqual({ success: false, error: 'skillWorkshopMainOnly' });
    await expect(handlers.get(channel)!({}, { agentId: 'main', name: 'release', draftId: '../outside' }))
      .resolves.toEqual({ success: false, error: 'skillWorkshopInvalidInput' });
    expect(request).not.toHaveBeenCalled();
  },
);

test.each([SkillWorkshopIpc.Read, SkillWorkshopIpc.Archive, SkillWorkshopIpc.Restore])(
  '%s validates untrusted IPC payloads before any native access', async channel => {
    const request = vi.fn();
    registerSkillWorkshopHandlers(new SkillWorkshopService(request));
    await expect(handlers.get(channel)!({}, null)).resolves.toEqual({ success: false, error: 'skillWorkshopMainOnly' });
    await expect(handlers.get(channel)!({}, { agentId: 'other', name: 'release', versionId: 'saved' }))
      .resolves.toEqual({ success: false, error: 'skillWorkshopMainOnly' });
    await expect(handlers.get(channel)!({}, { agentId: 'main', name: '../escape', versionId: 'saved' }))
      .resolves.toEqual({ success: false, error: 'skillWorkshopInvalidInput' });
    expect(request).not.toHaveBeenCalled();
  },
);

test('returns the sanitized native reason for a failure after publishing files', async () => {
  const request = vi.fn().mockRejectedValue(
    Object.assign(new Error('Could not record workshop history. access_token=secret-token'), { gatewayCode: 'INVALID_REQUEST' }),
  );
  registerSkillWorkshopHandlers(new SkillWorkshopService(request));
  await expect(handlers.get(SkillWorkshopIpc.Archive)!({}, { agentId: 'main', name: 'release' }))
    .resolves.toEqual({
      success: false,
      error: 'skillWorkshopChangeFailed',
      detail: 'Could not record workshop history. access_token=[REDACTED]',
    });
  expect(request).toHaveBeenCalledOnce();
});
