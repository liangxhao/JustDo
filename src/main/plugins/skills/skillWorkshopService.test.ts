import { describe, expect, test, vi } from 'vitest';

import type { GatewayRequestOptions } from '../../engine/types';
import { SkillWorkshopService } from './skillWorkshopService';

export const inventory = {
  agentId: 'main',
  mode: 'off',
  root: '/native/workshop',
  skills: [
    {
      name: 'release',
      description: 'Release checklist',
      updatedAtMs: 10,
      sizeBytes: 40,
      files: ['SKILL.md', 'references/check.md'],
      useCount: 0,
    },
  ],
  archived: [
    {
      name: 'release',
      live: true,
      versions: [{ id: 'before-patch', action: 'patch', createdAtMs: 9 }],
    },
    {
      name: 'retired',
      live: false,
      versions: [{ id: 'before-archive', action: 'archive', createdAtMs: 8 }],
    },
  ],
};
const change = {
  id: 'change-1',
  agentId: 'main',
  skillName: 'release',
  action: 'archive',
  actor: 'user',
  summary: 'Archived',
  createdAtMs: 11,
  versionId: 'backup-current',
};
function setup() {
  const request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'skills.workshop.list') return structuredClone(inventory);
    if (method === 'skills.workshop.changes') return { changes: [change] };
    if (method === 'skills.workshop.read') {
      const input = params as { name: string; filePath: string };
      return {
        name: input.name,
        filePath: input.filePath,
        content: 'Full instructions\nLast line',
        files: ['SKILL.md', 'references/check.md'],
      };
    }
    return { change: { ...change, action: method.endsWith('restore') ? 'restore' : 'archive' } };
  });
  return { request, service: new SkillWorkshopService(request as never) };
}
describe('native Workshop inventory, versions and single mutations', () => {
  test('reads native inventory and keeps live saved versions distinct from archived skills', async () => {
    const { service, request } = setup();
    expect(await service.list('main')).toEqual(inventory);
    expect(request).toHaveBeenCalledExactlyOnceWith('skills.workshop.list', { agentId: 'main' });
  });
  test('reads propose-mode inventory without changing the native setting', async () => {
    const { service, request } = setup();
    request.mockResolvedValueOnce({ ...inventory, mode: 'propose', drafts: [] });

    expect(await service.list('main')).toMatchObject({
      mode: 'propose',
      skills: inventory.skills,
      archived: inventory.archived,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith('skills.workshop.list', { agentId: 'main' });
  });
  test('reads the selected version and support file without proposal/CAS fields', async () => {
    const { service, request } = setup();
    expect(
      await service.read({
        agentId: 'main',
        name: 'release',
        versionId: 'before-patch',
        filePath: 'references/check.md',
      }),
    ).toMatchObject({ content: expect.stringContaining('Last line') });
    expect(request).toHaveBeenCalledExactlyOnceWith('skills.workshop.read', {
      agentId: 'main',
      name: 'release',
      versionId: 'before-patch',
      filePath: 'references/check.md',
    });
  });
  test('forwards bounded/exclusive feed parameters without inventing a cursor or total', async () => {
    const { service, request } = setup();
    expect(await service.changes({ agentId: 'main', limit: 200, beforeMs: 9 })).toEqual([change]);
    expect(request).toHaveBeenCalledWith('skills.workshop.changes', {
      agentId: 'main',
      limit: 200,
      beforeMs: 9,
    });
  });
  test('archive returns the native receipt; restore target differs from pre-change backup', async () => {
    const { service, request } = setup();
    expect(
      await service.archive({ agentId: 'main', name: 'release', reason: 'No longer useful' }),
    ).toEqual(change);
    expect(
      await service.restore({ agentId: 'main', name: 'release', versionId: 'before-patch' }),
    ).toEqual({ ...change, action: 'restore' });
    expect(request.mock.calls).toEqual([
      ['skills.workshop.archive', { agentId: 'main', name: 'release', reason: 'No longer useful' }],
      ['skills.workshop.restore', { agentId: 'main', name: 'release', versionId: 'before-patch' }],
    ]);
  });
  test('requires main before any operation', async () => {
    const { service, request } = setup();
    await expect(service.list('other')).rejects.toThrow('skillWorkshopMainOnly');
    await expect(service.changes({ agentId: 'other' })).rejects.toThrow('skillWorkshopMainOnly');
    await expect(service.read({ agentId: 'other', name: 'release' })).rejects.toThrow(
      'skillWorkshopMainOnly',
    );
    await expect(service.archive({ agentId: 'other', name: 'release' })).rejects.toThrow(
      'skillWorkshopMainOnly',
    );
    await expect(
      service.restore({ agentId: 'other', name: 'release', versionId: 'x' }),
    ).rejects.toThrow('skillWorkshopMainOnly');
    expect(request).not.toHaveBeenCalled();
  });
  test.each(['../escape', '/absolute', 'bad/name', '', 'UPPER'])(
    'rejects unsafe name %s before native access',
    async name => {
      const { service, request } = setup();
      await expect(service.read({ agentId: 'main', name })).rejects.toThrow(
        'skillWorkshopInvalidInput',
      );
      expect(request).not.toHaveBeenCalled();
    },
  );
  test.each(['../secret', '/secret', 'references/../secret', 'C:/secret', 'references\\secret'])(
    'rejects unsafe file %s',
    async filePath => {
      const { service, request } = setup();
      await expect(service.read({ agentId: 'main', name: 'release', filePath })).rejects.toThrow(
        'skillWorkshopInvalidInput',
      );
      expect(request).not.toHaveBeenCalled();
    },
  );
  test('requires explicit restore version and valid feed range', async () => {
    const { service, request } = setup();
    await expect(service.restore({ agentId: 'main', name: 'release' } as never)).rejects.toThrow(
      'skillWorkshopInvalidInput',
    );
    for (const limit of [0, 501, NaN, 1.5])
      await expect(service.changes({ agentId: 'main', limit })).rejects.toThrow(
        'skillWorkshopInvalidInput',
      );
    expect(request).not.toHaveBeenCalled();
  });
  test.each([
    { ...inventory, agentId: 'other' },
    { proposals: [] },
    { ...inventory, mode: 'pending' },
    { ...inventory, skills: [{ ...inventory.skills[0], useCount: -1 }] },
    { ...inventory, archived: [{ ...inventory.archived[0], live: undefined }] },
  ])('rejects incompatible or foreign inventory', async invalid => {
    const { service, request } = setup();
    request.mockResolvedValueOnce(invalid);
    await expect(service.list('main')).rejects.toThrow('skillWorkshopInvalidResponse');
  });
  test.each([
    { ...change, agentId: 'other' },
    { ...change, skillName: 'other' },
    { ...change, action: 'restore' },
    { ...change, actor: 'agent' },
    { ...change, createdAtMs: NaN },
    {},
  ])('never accepts a mismatched mutation receipt as success', async invalid => {
    const { service, request } = setup();
    request.mockResolvedValueOnce({ change: invalid });
    await expect(service.archive({ agentId: 'main', name: 'release' })).rejects.toThrow(
      'skillWorkshopInvalidResponse',
    );
    expect(request).toHaveBeenCalledOnce();
  });
  test.each([
    ['CLIENT_TIMEOUT', 'skillWorkshopChangeTimedOut'],
    ['CLIENT_CLOSED', 'skillWorkshopChangeDisconnected'],
  ])('does not replay a write after %s', async (code, error) => {
    const { service, request } = setup();
    request.mockRejectedValueOnce(Object.assign(new Error(code), { code, requestSent: true }));
    await expect(service.archive({ agentId: 'main', name: 'release' })).rejects.toThrow(
      error,
    );
    await service.list('main');
    await service.changes({ agentId: 'main' });
    expect(
      request.mock.calls.filter(([method]) => method === 'skills.workshop.archive'),
    ).toHaveLength(1);
    expect(request.mock.calls.some(([method]) => method.startsWith('skills.proposals.'))).toBe(
      false,
    );
  });
  test('keeps native explicit rejections separate from unknown outcomes', async () => {
    const { service, request } = setup();
    request.mockRejectedValueOnce(
      Object.assign(new Error('not allowed'), { gatewayCode: 'FORBIDDEN' }),
    );
    await expect(service.archive({ agentId: 'main', name: 'release' })).rejects.toMatchObject({
      message: 'skillWorkshopChangeRejected',
      detail: 'not allowed',
    });
  });
  test('serializes archive and restore for the same skill without duplicate submission', async () => {
    const { service, request } = setup();
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const pending = service.archive({ agentId: 'main', name: 'release' });
    await expect(
      service.restore({ agentId: 'main', name: 'release', versionId: 'x' }),
    ).rejects.toThrow('skillWorkshopBusy');
    finish({ change });
    await pending;
    expect(request).toHaveBeenCalledOnce();
  });
});

const selection = { agentId: 'main', name: 'release', draftId: 'release-12345678' };
const drafted = { id: selection.draftId, skillName: selection.name, summary: 'Checks', createdAtMs: 12 };
const applied = { ...change, action: 'write_file', id: 'change-2', summary: drafted.summary };

function setupDraft(captureGateway?: () => () => boolean) {
  const proposed = new Map([
    ['SKILL.md', 'Proposed instructions'],
    ['references/check.md', 'Proposed checks'],
    ['scripts/extra.sh', 'New support file'],
  ]);
  const current = new Map([
    ['SKILL.md', 'Current instructions'],
    ['references/check.md', 'Current checks'],
  ]);
  const write = vi.fn(async () => ({ changes: [applied] }));
  const state = { drafts: [drafted], changeConnectionBeforeWrite: () => {} };
  const request = vi.fn(async (method: string, params?: unknown, options?: GatewayRequestOptions): Promise<unknown> => {
    options?.assertBeforeSend?.();
    if (method === 'skills.workshop.list') return {
      ...inventory,
      drafts: state.drafts,
      skills: inventory.skills.map(skill => ({ ...skill, files: [...current.keys()] })),
    };
    if (method === 'skills.workshop.read') {
      const input = params as { name: string; draftId?: string; filePath: string };
      const source = input.draftId ? proposed : current;
      return {
        name: state.drafts.find(item => item.id === input.draftId)?.skillName ?? input.name,
        filePath: input.filePath, content: source.get(input.filePath), files: [...source.keys()],
      };
    }
    state.changeConnectionBeforeWrite();
    options?.assertBeforeSend?.();
    return write();
  });
  return { service: new SkillWorkshopService(request as never, captureGateway), state, current, proposed, request, write };
}

function reviewed(preview: { filePath: string; fingerprint: string }) {
  return { filePath: preview.filePath, fingerprint: preview.fingerprint };
}

describe('native Workshop draft reviews', () => {
  test('opens only the selected file and approves without preloading or re-reading unopened attachments', async () => {
    const { service, proposed, request } = setupDraft();
    const longPath = Array(8).fill('nested-directory-'.repeat(8)).join('/') + '/reference.md';
    proposed.set(longPath, 'Native handles the full relative path.');
    const preview = await service.previewDraft(selection);

    expect(preview).toMatchObject({
      context: {
        live: true,
        summary: drafted.summary,
        files: ['SKILL.md', 'references/check.md', 'scripts/extra.sh', longPath],
        liveFiles: ['SKILL.md', 'references/check.md'],
      },
      filePath: 'SKILL.md',
      content: 'Proposed instructions',
      before: 'Current instructions',
    });
    const previewCalls = [
      ['skills.workshop.list', { agentId: 'main' }],
      ['skills.workshop.read', { ...selection, filePath: 'SKILL.md' }],
      ['skills.workshop.read', { agentId: 'main', name: 'release', filePath: 'SKILL.md' }],
    ];
    expect(request.mock.calls).toEqual(previewCalls);

    request.mockClear();
    expect(await service.applyDraft({ ...selection, files: [reviewed(preview)] })).toEqual([applied]);
    expect(request.mock.calls).toEqual([...previewCalls, ['skills.workshop.applyDraft', selection]]);
  });

  test('refuses a stale approval when an inspected support file changed despite stable metadata', async () => {
    const { service, current, write, request } = setupDraft();
    const main = await service.previewDraft(selection);
    request.mockClear();
    const support = await service.previewDraft({ ...selection, filePath: 'references/check.md', context: main.context });
    expect(support).toMatchObject({
      context: main.context,
      filePath: 'references/check.md',
      content: 'Proposed checks',
      before: 'Current checks',
    });
    expect(request.mock.calls).toEqual([
      ['skills.workshop.read', { ...selection, filePath: support.filePath }],
      ['skills.workshop.read', { agentId: 'main', name: 'release', filePath: support.filePath }],
    ]);
    current.set(support.filePath, 'New live checks');

    await expect(service.applyDraft({ ...selection, files: [reviewed(main), reviewed(support)] }))
      .rejects.toThrow('skillWorkshopDraftStale');
    expect(write).not.toHaveBeenCalled();
  });

  test('requires a fresh review when the native draft gains a file', async () => {
    const { service, proposed, write } = setupDraft();
    const preview = await service.previewDraft(selection);
    proposed.set('references/added.md', 'New native attachment');

    await expect(service.previewDraft({ ...selection, filePath: 'references/check.md', context: preview.context }))
      .rejects.toThrow('skillWorkshopDraftStale');
    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] }))
      .rejects.toThrow('skillWorkshopDraftStale');
    expect(write).not.toHaveBeenCalled();
  });

  test('stops approval when an inspected support read reports paths added after the primary read', async () => {
    const { service, proposed, request, write } = setupDraft();
    const main = await service.previewDraft(selection);
    const support = await service.previewDraft({ ...selection, filePath: 'references/check.md', context: main.context });
    const gateway = request.getMockImplementation()!;
    request.mockImplementation((method, params, options) => {
      const target = params as { draftId?: string; filePath?: string };
      if (method === 'skills.workshop.read' && target.draftId === selection.draftId && target.filePath === support.filePath)
        proposed.set('references/added.md', 'Attachment added during preflight');
      return gateway(method, params, options);
    });

    await expect(service.applyDraft({ ...selection, files: [reviewed(main), reviewed(support)] }))
      .rejects.toThrow('skillWorkshopDraftStale');
    expect(write).not.toHaveBeenCalled();
  });

  test('rebuilds the live comparison before approval even if a reused preview omitted it', async () => {
    const { service, write } = setupDraft();
    const primary = await service.previewDraft(selection);
    const support = await service.previewDraft({
      ...selection,
      filePath: 'references/check.md',
      context: { ...primary.context, liveFiles: ['SKILL.md'] },
    });

    expect(support.before).toBeNull();
    await expect(service.applyDraft({ ...selection, files: [reviewed(primary), reviewed(support)] }))
      .rejects.toThrow('skillWorkshopDraftStale');
    expect(write).not.toHaveBeenCalled();
  });

  test('does not gate review on unrelated archive metadata or usage counters', async () => {
    const { service, request } = setupDraft();
    const listReply = {
      ...inventory, archived: [null], drafts: [drafted],
      skills: [{ ...inventory.skills[0], useCount: 'unavailable' }],
    };
    request.mockResolvedValueOnce(listReply);
    const preview = await service.previewDraft(selection);

    request.mockResolvedValueOnce(listReply);
    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] })).resolves.toEqual([applied]);
  });

  test('reports a failed preflight read as not submitted even if the read reached the Gateway', async () => {
    const { service, request, write } = setupDraft();
    const preview = await service.previewDraft(selection);
    request.mockRejectedValueOnce(Object.assign(new Error('lost inventory response'), {
      code: 'CLIENT_TIMEOUT', requestSent: true,
    }));

    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] }))
      .rejects.toThrow('skillWorkshopDraftReviewNotSent');
    expect(write).not.toHaveBeenCalled();
  });

  test('never discards a draft whose current name and identity do not match the request', async () => {
    const { service, state, write, request } = setupDraft();
    state.drafts = [{ ...drafted, skillName: 'another-skill' }];

    await expect(service.discardDraft(selection)).rejects.toThrow('skillWorkshopDraftStale');

    expect(request).toHaveBeenCalledExactlyOnceWith('skills.workshop.read', { ...selection, filePath: 'SKILL.md' });
    expect(write).not.toHaveBeenCalled();
  });

  test('accepts native no-op apply and discard receipts without requiring a live skill change', async () => {
    const { service, request, write } = setupDraft();
    write.mockResolvedValue({ changes: [] });
    const preview = await service.previewDraft(selection);

    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] })).resolves.toEqual([]);
    request.mockClear();
    await expect(service.discardDraft(selection)).resolves.toEqual([]);
    expect(request.mock.calls).toEqual([
      ['skills.workshop.read', { ...selection, filePath: 'SKILL.md' }],
      ['skills.workshop.discardDraft', selection],
    ]);
  });

  test('allows discard of a pending draft during an unrelated mutation of its live copy', async () => {
    const { service, request, write } = setupDraft();
    let finish!: (receipt: { change: typeof change }) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const archiving = service.archive({ agentId: selection.agentId, name: selection.name });
    write.mockResolvedValueOnce({ changes: [] });

    await expect(service.discardDraft(selection)).resolves.toEqual([]);
    finish({ change });
    await expect(archiving).resolves.toEqual(change);
  });

  test('does not submit a review when its preflight Gateway generation changes at dispatch', async () => {
    let generation = 0;
    const { service, state, write } = setupDraft(() => {
      const captured = generation;
      return () => captured === generation;
    });
    const preview = await service.previewDraft(selection);
    state.changeConnectionBeforeWrite = () => { generation++; };

    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] }))
      .rejects.toThrow('skillWorkshopDraftStale');
    expect(write).not.toHaveBeenCalled();
  });

  test('leaves an unacknowledged apply uncertain and never repeats the request', async () => {
    const { service, write } = setupDraft();
    const preview = await service.previewDraft(selection);
    write.mockRejectedValueOnce(Object.assign(new Error('lost response'), {
      code: 'CLIENT_TIMEOUT', requestSent: true,
    }));

    await expect(service.applyDraft({ ...selection, files: [reviewed(preview)] }))
      .rejects.toThrow('skillWorkshopChangeTimedOut');

    expect(write).toHaveBeenCalledOnce();
  });
});
