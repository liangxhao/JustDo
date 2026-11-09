import { expect, it, vi } from 'vitest';

import { verifyTeamRuntimeUseCase } from '../contracts/runtimeAdmission';

const selection = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } as const;
const pending = { runtimeId: 'acp-claude', registered: true, reason: 'runtime-policy-check-required',
  verifiedUseCases: [], permissionModes: [] };
const ready = { runtimeId: 'acp-claude', registered: true, verifiedUseCases: ['conversation', 'collaboration'],
  permissionModes: ['full'], modelRef: 'acp-claude/Vendor/Model' };
const input = { inventory: { runtimes: [pending] }, selection, useCase: 'collaboration' as const, permissionMode: 'full' };

it('allows only explicit policy preparation to resolve a runtime before verifying collaboration', async () => {
  const resolve = vi.fn(async () => ready);
  await expect(verifyTeamRuntimeUseCase({ ...input, resolve })).resolves.toMatchObject({
    runtimeId: 'acp-claude', modelRef: ready.modelRef,
  });
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude', model: selection.model });
});

it('does not use an inventory model ref as live resolution evidence', async () => {
  const resolve = vi.fn(async () => ready);
  const evidence = await verifyTeamRuntimeUseCase({ ...input, inventory: { runtimes: [ready] }, resolve });
  expect(evidence).not.toHaveProperty('modelRef');
  expect(resolve).not.toHaveBeenCalled();
});

it('does not turn a successful conversation policy check into Team qualification', async () => {
  const resolve = vi.fn(async () => ({ ...ready, verifiedUseCases: ['conversation'] }));
  await expect(verifyTeamRuntimeUseCase({ ...input, resolve })).rejects.toThrow('teamExecutionRuntimeNotVerified');
});

it('does not attempt preparation for any other unverified reason', async () => {
  const resolve = vi.fn(async () => ready);
  await expect(verifyTeamRuntimeUseCase({ ...input, resolve,
    inventory: { runtimes: [{ ...pending, reason: 'runtime-not-verified' }] },
  })).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(resolve).not.toHaveBeenCalled();
});

it('revalidates a fixed opaque model instead of resolving a changed native default', async () => {
  const resolve = vi.fn(async () => ready);
  await verifyTeamRuntimeUseCase({ ...input, resolve, expectedModelRef: ready.modelRef });
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'Vendor/Model' } });
  resolve.mockResolvedValue({ ...ready, modelRef: 'acp-claude/new-default' });
  await expect(verifyTeamRuntimeUseCase({ ...input, resolve, expectedModelRef: ready.modelRef }))
    .rejects.toThrow('teamExecutionSelectionInvalid');
});

it('requires selected-model discussion evidence even when another model qualified the runtime inventory', async () => {
  const inventory = { runtimes: [{ ...ready, verifiedUseCases: ['conversation', 'collaboration', 'discussion'] }] };
  const resolve = vi.fn(async () => ({ ...ready, modelRef: 'acp-claude/opus' }));
  const request = { inventory, selection: { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'opus' } },
    expectedModelRef: 'acp-claude/opus', useCase: 'discussion' as const, permissionMode: 'full', resolve };
  await expect(verifyTeamRuntimeUseCase(request)).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'opus' } });
  resolve.mockResolvedValue({ ...ready, modelRef: 'acp-claude/opus',
    verifiedUseCases: ['conversation', 'collaboration', 'discussion'] });
  await expect(verifyTeamRuntimeUseCase(request)).resolves.toMatchObject({ runtimeId: 'acp-claude' });
});
