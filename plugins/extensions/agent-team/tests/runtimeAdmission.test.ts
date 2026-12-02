import { expect, it, vi } from 'vitest';

import { resolveTeamRuntimeSelection } from '../contracts/runtimeAdmission';

const selection = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } as const;
const ready = { runtimeId: 'acp-claude', registered: true, verifiedUseCases: ['conversation', 'collaboration'],
  permissionModes: ['full'], modelRef: 'acp-claude/Vendor/Model' };
const input = { selection, useCase: 'collaboration' as const, permissionMode: 'full' };

it('actively resolves the runtime default before pinning a collaboration model', async () => {
  const resolve = vi.fn(async () => ready);
  await expect(resolveTeamRuntimeSelection({ ...input, resolve })).resolves.toMatchObject({
    runtimeId: 'acp-claude', modelRef: ready.modelRef,
  });
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude', model: selection.model });
});

it('does not turn a successful conversation policy check into Team qualification', async () => {
  const resolve = vi.fn(async () => ({ ...ready, verifiedUseCases: ['conversation'] }));
  await expect(resolveTeamRuntimeSelection({ ...input, resolve })).rejects.toThrow('teamExecutionRuntimeNotVerified');
});

it('revalidates a fixed opaque model instead of resolving a changed native default', async () => {
  const resolve = vi.fn(async () => ready);
  await resolveTeamRuntimeSelection({ ...input, resolve, expectedModelRef: ready.modelRef });
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'Vendor/Model' }, reuseVerifiedModelFor: 'collaboration' });
  resolve.mockResolvedValue({ ...ready, modelRef: 'acp-claude/new-default' });
  await expect(resolveTeamRuntimeSelection({ ...input, resolve, expectedModelRef: ready.modelRef }))
    .rejects.toThrow('teamExecutionSelectionInvalid');
});

it('requires discussion qualification in the exact model response', async () => {
  const resolve = vi.fn(async () => ({ ...ready, modelRef: 'acp-claude/opus' }));
  const request = { selection: { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'opus' } },
    expectedModelRef: 'acp-claude/opus', useCase: 'discussion' as const, permissionMode: 'full', resolve };
  await expect(resolveTeamRuntimeSelection(request)).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'opus' },
    reuseVerifiedModelFor: 'discussion' });
  resolve.mockResolvedValue({ ...ready, modelRef: 'acp-claude/opus',
    verifiedUseCases: ['conversation', 'collaboration', 'discussion'] });
  await expect(resolveTeamRuntimeSelection(request)).resolves.toMatchObject({ runtimeId: 'acp-claude' });
});
