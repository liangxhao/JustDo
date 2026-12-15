import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { MarketplaceInstallOperation, PluginKind } from '../../../shared/plugins/marketplace';
import { PluginOperationIpc } from '../../../shared/plugins/pluginOperation';
import type { GatewaySkillEntry, GatewaySkillStatus } from '../../engine/types';
import { PluginInstallationService, PluginInstallOrigin } from '../../plugins/installation';
import { OpenClawSkillService } from '../../plugins/skills';
import { SkillStateConfirmationError } from '../../plugins/skills/openclawSkillService';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

import { registerSkillHandlers } from './skills';

const createSkill = (
  source: GatewaySkillEntry['source'],
  overrides: Partial<GatewaySkillEntry> = {},
): GatewaySkillEntry => ({
  name: 'Example skill',
  description: 'Example description',
  source,
  bundled: false,
  filePath: 'C:/skills/example/SKILL.md',
  baseDir: 'C:/skills/example',
  skillKey: 'example',
  always: false,
  eligible: true,
  disabled: false,
  blockedByAllowlist: false,
  missing: { bins: [], env: [], config: [], os: [] },
  install: [],
  configChecks: [],
  ...overrides,
});

const createStatus = (skill: GatewaySkillEntry): GatewaySkillStatus => ({
  workspaceDir: 'C:/workspace',
  managedSkillsDir: 'C:/skills',
  skills: [skill],
});

beforeEach(() => {
  handlers.clear();
  vi.restoreAllMocks();
});

afterEach(() => vi.useRealTimers());

test.each(['install', 'update'] as const)(
  'uses the native skill key and preserves activation policy for market %s',
  async operation => {
    const skill = createSkill('openclaw-managed', { skillKey: 'native-key', disabled: true });
    const waitForInstalledStatus = vi.fn(async () => createStatus(skill));
    const updateConfig = vi.fn(async () => ({ ok: true }));
    const waitForEnabledStatus = vi.fn(async () => createStatus({ ...skill, disabled: false }));
    const installation = new PluginInstallationService();
    registerSkillHandlers({
      skillService: {
        getStatus: vi.fn(async () => createStatus(skill)),
        waitForInstalledStatus,
        updateConfig,
        waitForEnabledStatus,
      } as unknown as OpenClawSkillService,
      skillFileService: {
        importPath: vi.fn(async () => ({ success: true, skillId: 'frontmatter-name' })),
        deleteDirectory: vi.fn(),
        getManagedSkillPath: () => skill.baseDir,
      },
      installationService: installation,
    });

    const result = await installation.install({
      operation,
      origin: PluginInstallOrigin.MARKETPLACE,
      payload: { kind: PluginKind.SKILL, sourcePath: 'C:/download' },
    });

    expect(result).toMatchObject({
      success: true,
      pluginId: skill.skillKey,
      installPath: skill.baseDir,
    });
    if (operation === 'install') {
      expect(updateConfig).toHaveBeenCalledExactlyOnceWith({
        skillKey: skill.skillKey,
        enabled: true,
      });
      expect(waitForEnabledStatus).toHaveBeenCalledExactlyOnceWith(skill.skillKey, true, {
        source: skill.source,
        baseDir: skill.baseDir,
      });
    } else {
      expect(updateConfig).not.toHaveBeenCalled();
      expect(waitForInstalledStatus).toHaveBeenCalledExactlyOnceWith(skill.baseDir);
    }
  },
);

test.each(['discovery-unconfirmed', 'enable-rejected', 'publication-unconfirmed'])(
  'keeps the committed skill installation after %s without replaying files or guessing a key',
  async failure => {
    const skill = createSkill('openclaw-managed', { skillKey: 'native-key', disabled: true });
    const importPath = vi.fn(async () => ({ success: true, skillId: 'frontmatter-name' }));
    const updateConfig = vi.fn(async () => ({ ok: false, error: 'Enable rejected' }));
    if (failure === 'publication-unconfirmed')
      updateConfig.mockResolvedValue({ ok: true, error: '' });
    const installation = new PluginInstallationService();
    registerSkillHandlers({
      skillService: {
        waitForInstalledStatus:
          failure === 'discovery-unconfirmed'
            ? vi.fn().mockRejectedValue(new Error('Discovery unconfirmed'))
            : vi.fn(async () => createStatus(skill)),
        updateConfig,
        waitForEnabledStatus: vi.fn().mockRejectedValue(new Error('Publication unconfirmed')),
      } as unknown as OpenClawSkillService,
      skillFileService: {
        importPath,
        deleteDirectory: vi.fn(),
        getManagedSkillPath: () => skill.baseDir,
      },
      installationService: installation,
    });

    const result = await installation.install({
      operation: MarketplaceInstallOperation.INSTALL,
      origin: PluginInstallOrigin.MARKETPLACE,
      payload: { kind: PluginKind.SKILL, sourcePath: 'C:/download' },
    });

    expect(result).toMatchObject({
      success: false,
      installationCommitted: true,
      installPath: skill.baseDir,
    });
    expect(result.pluginId).toBe(failure === 'discovery-unconfirmed' ? undefined : skill.skillKey);
    expect(importPath).toHaveBeenCalledOnce();
    expect(updateConfig).toHaveBeenCalledTimes(failure === 'discovery-unconfirmed' ? 0 : 1);
  },
);

test('rejects invalid progress correlation before admitting a skill mutation', async () => {
  const getStatus = vi.fn();
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:setEnabled')!(
      undefined,
      { id: 'example', enabled: true },
      { requestId: '../private-path' },
    ),
  ).resolves.toMatchObject({ success: false });

  expect(getStatus).not.toHaveBeenCalled();
});

test('does not report a market update successful without its authoritative native identity', async () => {
  const installation = new PluginInstallationService();
  const updateConfig = vi.fn();
  registerSkillHandlers({
    skillService: {
      waitForInstalledStatus: vi.fn().mockRejectedValue(new Error('Discovery unavailable')),
      updateConfig,
    } as unknown as OpenClawSkillService,
    skillFileService: {
      importPath: vi.fn(async () => ({ success: true, skillId: 'frontmatter-name' })),
      getManagedSkillPath: () => 'C:/skills/frontmatter-name',
      deleteDirectory: vi.fn(),
    },
    installationService: installation,
  });

  const result = await installation.install({
    operation: MarketplaceInstallOperation.UPDATE,
    origin: PluginInstallOrigin.MARKETPLACE,
    payload: { kind: PluginKind.SKILL, sourcePath: 'C:/download' },
  });

  expect(result).toMatchObject({
    success: false,
    installationCommitted: true,
    failedStage: 'refreshing_inventory',
  });
  expect(result.pluginId).toBeUndefined();
  expect(updateConfig).not.toHaveBeenCalled();
});

test('reports saved skill state confirmation only to the requesting window', async () => {
  const skill = createSkill('openclaw-managed');
  const sender = { isDestroyed: () => false, send: vi.fn() };
  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
      updateConfig: vi.fn(async () => ({ ok: true })),
      waitForEnabledStatus: vi.fn(async () => createStatus({ ...skill, disabled: true })),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await handlers.get('skills:setEnabled')!(
    { sender },
    { id: skill.skillKey, enabled: false },
    { requestId: 'skill-operation' },
  );

  expect(sender.send.mock.calls.map(call => call[1].stage)).toEqual([
    'queued',
    'validating',
    'disabling',
    'confirming',
  ]);
  expect(
    sender.send.mock.calls.every(
      call => call[0] === PluginOperationIpc.Progress && call[1].requestId === 'skill-operation',
    ),
  ).toBe(true);
});

test.each([
  'openclaw-managed',
  'openclaw-workspace',
  'agents-skills-project',
] as const)('deletes skills whose source is %s end to end', async source => {
  const skill = createSkill(source);
  const getStatus = vi
    .fn<() => Promise<GatewaySkillStatus>>()
    .mockResolvedValueOnce(createStatus(skill))
    .mockResolvedValueOnce({ ...createStatus(skill), skills: [] });
  const deleteDirectory = vi.fn();

  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: skill.skillKey,
      source,
    }),
  ).resolves.toMatchObject({ success: true, skills: [] });
  expect(deleteDirectory).toHaveBeenCalledWith(skill.baseDir);
});

test('refuses to delete the resolved target of a home-directory skill', async () => {
  const skill = createSkill('agents-skills-personal', {
    baseDir: 'C:/workspace/skills/example',
    filePath: 'C:/workspace/skills/example/SKILL.md',
  });
  const getStatus = vi.fn(async () => createStatus(skill));
  const deleteDirectory = vi.fn();
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  const result = await handlers.get('skills:delete')?.(undefined, {
    id: skill.skillKey,
    source: skill.source,
  });

  expect(result).toMatchObject({ success: false });
  expect(deleteDirectory).not.toHaveBeenCalled();
});

test('rejects noncanonical source names', async () => {
  const getStatus = vi.fn();

  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, { id: 'example', source: 'managed' }),
  ).resolves.toEqual({
    success: false,
    error: 'Skill id and source are required',
    failedStage: 'queued',
  });
  expect(getStatus).not.toHaveBeenCalled();
});

test('keeps committed skill deletion successful when the native status refresh fails', async () => {
  const removed = createSkill('openclaw-managed');
  const retained = createSkill('openclaw-workspace', {
    filePath: 'C:/workspace/skills/example/SKILL.md',
    baseDir: 'C:/workspace/skills/example',
  });
  const sibling = createSkill('openclaw-managed', {
    name: 'Unrelated skill',
    skillKey: 'sibling',
    filePath: 'C:/skills/sibling/SKILL.md',
    baseDir: 'C:/skills/sibling',
  });
  const getStatus = vi
    .fn<() => Promise<GatewaySkillStatus>>()
    .mockResolvedValueOnce({ ...createStatus(removed), skills: [removed, retained, sibling] })
    .mockRejectedValueOnce(new Error('Gateway not connected'));
  const deleteDirectory = vi.fn();
  const onMarketplacePluginDeleted = vi.fn();
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
    onMarketplacePluginDeleted,
  });

  const result = await handlers.get('skills:delete')?.(undefined, {
    id: removed.skillKey,
    source: removed.source,
  });

  expect(result).toMatchObject({
    success: true,
    refreshWarning: true,
    skills: [
      { id: retained.skillKey, source: retained.source, skillPath: retained.filePath },
      { id: sibling.skillKey, source: sibling.source, skillPath: sibling.filePath },
    ],
  });
  expect((result as { skills: unknown[] }).skills).toHaveLength(2);
  expect(deleteDirectory).toHaveBeenCalledExactlyOnceWith(removed.baseDir);
  expect(onMarketplacePluginDeleted).toHaveBeenCalledExactlyOnceWith(
    PluginKind.SKILL,
    removed.skillKey,
    removed.baseDir,
  );
  expect(getStatus).toHaveBeenCalledTimes(2);
});

test('reports an actual skill deletion failure without reading a replacement inventory', async () => {
  const skill = createSkill('openclaw-managed');
  const getStatus = vi.fn(async () => createStatus(skill));
  const deleteDirectory = vi.fn().mockRejectedValue(new Error('Directory is locked'));
  const onMarketplacePluginDeleted = vi.fn();
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
    onMarketplacePluginDeleted,
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: skill.skillKey,
      source: skill.source,
    }),
  ).resolves.toEqual({ success: false, error: 'Directory is locked', failedStage: 'uninstalling' });
  expect(getStatus).toHaveBeenCalledOnce();
  expect(onMarketplacePluginDeleted).not.toHaveBeenCalled();
});

test('refreshes native discovery after a successful archive import', async () => {
  const skill = createSkill('openclaw-managed');
  const requestGateway = vi.fn().mockResolvedValueOnce(createStatus(skill));
  const importPath = vi.fn().mockResolvedValue({ success: true, skillId: skill.name });
  registerSkillHandlers({
    skillService: new OpenClawSkillService(
      () => ({ requestGateway }),
      () => ({ request: requestGateway }),
    ),
    skillFileService: {
      importPath,
      deleteDirectory: vi.fn(),
      getManagedSkillPath: () => skill.baseDir,
    },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:import')?.(undefined, 'C:/imports/skill.zip'),
  ).resolves.toMatchObject({ success: true, skillId: skill.name });

  expect(importPath).toHaveBeenCalledExactlyOnceWith('C:/imports/skill.zip');
  expect(importPath).toHaveBeenCalledBefore(requestGateway);
  expect(requestGateway).toHaveBeenCalledExactlyOnceWith(
    'skills.status',
    { agentId: 'main', refresh: true },
    expect.objectContaining({ timeoutMs: 5_000 }),
  );
});

test('keeps successful imports successful if native discovery is disconnected', async () => {
  const requestGateway = vi.fn().mockRejectedValue(new Error('Gateway disconnected'));
  const importPath = vi.fn().mockResolvedValue({ success: true, skillId: 'example' });
  registerSkillHandlers({
    skillService: new OpenClawSkillService(
      () => ({ requestGateway }),
      () => ({ request: requestGateway }),
    ),
    skillFileService: {
      importPath,
      deleteDirectory: vi.fn(),
      getManagedSkillPath: () => 'C:/skills/example',
    },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:import')?.(undefined, 'C:/imports/skill.zip'),
  ).resolves.toMatchObject({ success: true, skillId: 'example', refreshWarning: true });
  expect(importPath).toHaveBeenCalledOnce();
});

test('returns the authoritative same-name fallback from refreshed native discovery after deletion', async () => {
  const removed = createSkill('openclaw-managed');
  const fallback = createSkill('openclaw-bundled', {
    bundled: true,
    baseDir: 'C:/runtime/skills/example',
    filePath: 'C:/runtime/skills/example/SKILL.md',
  });
  const requestGateway = vi
    .fn()
    .mockResolvedValueOnce(createStatus(removed))
    .mockResolvedValueOnce(createStatus(fallback));
  const deleteDirectory = vi.fn();
  registerSkillHandlers({
    skillService: new OpenClawSkillService(
      () => ({ requestGateway }),
      () => ({ request: requestGateway }),
    ),
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: removed.skillKey,
      source: removed.source,
    }),
  ).resolves.toMatchObject({
    success: true,
    skills: [{ source: fallback.source, skillPath: fallback.filePath }],
  });
  expect(deleteDirectory).toHaveBeenCalledExactlyOnceWith(removed.baseDir);
  expect(requestGateway).toHaveBeenNthCalledWith(
    2,
    'skills.status',
    { agentId: 'main', refresh: true },
    expect.any(Object),
  );
});

test('preserves a same-directory skill reimported by another operation before deletion refresh', async () => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  const removed = createSkill('openclaw-managed');
  const reimported = createSkill('openclaw-managed', { description: 'New incarnation' });
  const requestGateway = vi
    .fn()
    .mockResolvedValueOnce(createStatus(removed))
    .mockResolvedValueOnce(createStatus(reimported));
  const deleteDirectory = vi.fn();
  registerSkillHandlers({
    skillService: new OpenClawSkillService(
      () => ({ requestGateway }),
      () => ({ request: requestGateway }),
    ),
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: removed.skillKey,
      source: removed.source,
    }),
  ).resolves.toMatchObject({ success: true, skills: [{ description: 'New incarnation' }] });
  expect(deleteDirectory).toHaveBeenCalledOnce();
});

test('does not restore a deleted skill from the native watcher cache before discovery catches up', async () => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(false);
  const removed = createSkill('openclaw-managed');
  const getStatus = vi.fn().mockResolvedValue(createStatus(removed));
  const deleteDirectory = vi.fn();
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')!(undefined, { id: removed.skillKey, source: removed.source }),
  ).resolves.toMatchObject({ success: true, skills: [] });
  expect(deleteDirectory).toHaveBeenCalledExactlyOnceWith(removed.baseDir);
  expect(getStatus).toHaveBeenCalledTimes(2);
  expect(getStatus).toHaveBeenLastCalledWith(undefined, { connectedOnly: true, refresh: true });
});

test('inventory reads use an existing connection without entering Gateway startup', async () => {
  const requestGateway = vi.fn();
  registerSkillHandlers({
    skillService: new OpenClawSkillService(() => ({ requestGateway })),
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });
  await expect(handlers.get('skills:list')!()).resolves.toMatchObject({
    success: false,
    gatewayOffline: true,
  });
  expect(requestGateway).not.toHaveBeenCalled();
});

test('serializes file mutations through native inventory convergence across callers', async () => {
  const skill = createSkill('openclaw-managed');
  let finishRefresh!: (status: GatewaySkillStatus) => void;
  const getStatus = vi
    .fn()
    .mockResolvedValueOnce(createStatus(skill))
    .mockReturnValueOnce(
      new Promise(resolve => {
        finishRefresh = resolve;
      }),
    )
    .mockResolvedValue(createStatus(skill));
  const importPath = vi.fn().mockResolvedValue({ success: true, skillId: skill.name });
  registerSkillHandlers({
    skillService: { getStatus } as unknown as OpenClawSkillService,
    skillFileService: { importPath, deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });
  const deletion = handlers.get('skills:delete')!(undefined, {
    id: skill.skillKey,
    source: skill.source,
  });
  await vi.waitFor(() => expect(getStatus).toHaveBeenCalledTimes(2));
  const importing = handlers.get('skills:import')!(undefined, 'C:/imports/skill.zip');
  await Promise.resolve();
  expect(importPath).not.toHaveBeenCalled();

  finishRefresh({ ...createStatus(skill), skills: [] });

  await expect(deletion).resolves.toMatchObject({ success: true, skills: [] });
  await expect(importing).resolves.toMatchObject({ success: true });
  expect(importPath).toHaveBeenCalledOnce();
});

test('returns the skill import validation error to the renderer', async () => {
  const importPath = vi.fn(async () => ({
    success: false,
    error:
      'SKILL.md "name" must be 1-64 characters and contain only lowercase letters, numbers, and single hyphens.',
  }));

  registerSkillHandlers({
    skillService: {} as OpenClawSkillService,
    skillFileService: { importPath },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:import')?.(undefined, 'C:/skills/invalid-skill'),
  ).resolves.toEqual({
    success: false,
    skillId: undefined,
    failedStage: 'installing',
    error:
      'SKILL.md "name" must be 1-64 characters and contain only lowercase letters, numbers, and single hyphens.',
  });
  expect(importPath).toHaveBeenCalledWith('C:/skills/invalid-skill');
});

test('does not delete a same-key skill from a different source', async () => {
  const skill = createSkill('openclaw-workspace');
  const deleteDirectory = vi.fn();

  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: skill.skillKey,
      source: 'openclaw-managed',
    }),
  ).resolves.toEqual({
    success: false,
    error: 'Only user-owned skills can be deleted',
    failedStage: 'validating',
  });
  expect(deleteDirectory).not.toHaveBeenCalled();
});

test('does not delete bundled skills even when their source looks user-owned', async () => {
  const skill = createSkill('openclaw-managed', { bundled: true });
  const deleteDirectory = vi.fn();

  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:delete')?.(undefined, {
      id: skill.skillKey,
      source: skill.source,
    }),
  ).resolves.toEqual({
    success: false,
    error: 'Only user-owned skills can be deleted',
    failedStage: 'validating',
  });
  expect(deleteDirectory).not.toHaveBeenCalled();
});

test('returns scope and action capabilities with the authoritative skill list', async () => {
  const bundled = createSkill('openclaw-custodian', { bundled: true });
  const linked = createSkill('openclaw-managed', {
    skillKey: 'linked',
    clawhub: { status: 'linked', valid: true, installedVersion: '2.6' },
  });
  const invalid = createSkill('openclaw-managed', {
    skillKey: 'invalid',
    clawhub: { status: 'invalid', valid: false, installedVersion: 'stale' },
  });
  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => ({ ...createStatus(bundled), skills: [bundled, linked, invalid] })),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  const result = await handlers.get('skills:list')?.();

  expect(result).toMatchObject({
    success: true,
    skills: [
      {
        id: 'example',
        scope: 'system',
        management: {
          disable: { allowed: true },
          remove: { allowed: false, reason: 'managed-by-system' },
        },
      },
      { id: 'linked', version: '2.6' },
      { id: 'invalid', version: undefined },
    ],
  });
});

test('retains the parent extension identity in listed and updated skill capabilities', async () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-source-ipc-'));
  try {
    const stateDir = path.join(fixtureRoot, 'state');
    const pluginDir = path.join(stateDir, 'extensions', 'directory-alias');
    const skillDir = path.join(pluginDir, 'skills', 'example');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'openclaw.plugin.json'), '{"id":"native-parent"}');
    const publishedDir = path.join(stateDir, 'plugin-skills', 'example');
    fs.mkdirSync(path.dirname(publishedDir), { recursive: true });
    fs.symlinkSync(skillDir, publishedDir, 'junction');
    const skill = createSkill('openclaw-extra', {
      baseDir: publishedDir,
      filePath: path.join(publishedDir, 'SKILL.md'),
    });
    registerSkillHandlers({
      skillService: {
        getStatus: vi.fn(async () => createStatus(skill)),
        updateConfig: vi.fn(async () => ({ ok: true })),
        waitForEnabledStatus: vi.fn(async () => createStatus({ ...skill, disabled: true })),
      } as unknown as OpenClawSkillService,
      skillFileService: { deleteDirectory: vi.fn() },
      installationService: new PluginInstallationService(),
    });
    const expected = {
      success: true,
      skills: [
        {
          management: {
            remove: { allowed: false, managedById: 'native-parent' },
            configure: { allowed: false, managedById: 'native-parent' },
          },
        },
      ],
    };

    await expect(handlers.get('skills:list')?.()).resolves.toMatchObject(expected);
    await expect(
      handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled: false }),
    ).resolves.toMatchObject(expected);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test.each([false, true])(
  'uses native configuration to set a generated plugin skill enabled=%s while protecting its files',
  async enabled => {
    const skill = createSkill('openclaw-extra', {
      filePath: 'C:/state/plugin-skills/browser-automation/SKILL.md',
      baseDir: 'C:/state/plugin-skills/browser-automation',
    });
    const updateConfig = vi.fn(async () => ({ ok: true }));
    const deleteDirectory = vi.fn();
    registerSkillHandlers({
      skillService: {
        getStatus: vi.fn(async () => createStatus(skill)),
        updateConfig,
        waitForEnabledStatus: vi.fn(async () => createStatus({ ...skill, disabled: !enabled })),
      } as unknown as OpenClawSkillService,
      skillFileService: { deleteDirectory },
      installationService: new PluginInstallationService(),
    });

    const result = await handlers.get('skills:list')?.();

    expect(result).toMatchObject({
      success: true,
      skills: [
        {
          scope: 'extension',
          ownershipScope: 'personal',
          management: {
            enable: { allowed: true },
            disable: { allowed: true },
            remove: { allowed: false, reason: 'managed-by-extension' },
            configure: { allowed: false, reason: 'managed-by-extension' },
          },
        },
      ],
    });
    await expect(
      handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled }),
    ).resolves.toMatchObject({
      success: true,
      skills: [{ enabled }],
    });
    await expect(
      handlers.get('skills:delete')?.(undefined, { id: skill.skillKey, source: skill.source }),
    ).resolves.toMatchObject({ success: false });
    expect(updateConfig).toHaveBeenCalledExactlyOnceWith({ skillKey: skill.skillKey, enabled });
    expect(deleteDirectory).not.toHaveBeenCalled();
  },
);

test('allows enabling configuration for a skill with missing runtime requirements', async () => {
  const skill = createSkill('openclaw-managed', { eligible: false, disabled: true });
  const getStatus = vi
    .fn(async () => createStatus({ ...skill, disabled: false }))
    .mockResolvedValueOnce(createStatus(skill));
  const updateConfig = vi.fn(async () => ({ ok: true }));
  registerSkillHandlers({
    skillService: {
      getStatus,
      updateConfig,
      waitForEnabledStatus: OpenClawSkillService.prototype.waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled: true }),
  ).resolves.toMatchObject({ success: true, skills: [{ enabled: true, eligible: false }] });
  expect(updateConfig).toHaveBeenCalledWith({ skillKey: skill.skillKey, enabled: true });
});

test('reports an opt-in skill as disabled until its native enable requirement is satisfied', async () => {
  const skill = createSkill('openclaw-bundled', {
    name: 'coding-agent',
    skillKey: 'coding-agent',
    bundled: true,
    eligible: false,
    disabled: false,
    missing: {
      bins: [],
      anyBins: ['claude', 'codex', 'opencode'],
      env: [],
      config: ['skills.entries.coding-agent.enabled'],
      os: [],
    },
  });
  const getStatus = vi.fn(async () => createStatus(skill));
  const updateConfig = vi.fn(async () => ({ ok: true }));
  registerSkillHandlers({
    skillService: {
      getStatus,
      updateConfig,
      waitForEnabledStatus: OpenClawSkillService.prototype.waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(handlers.get('skills:list')?.()).resolves.toMatchObject({
    skills: [{ enabled: false, management: { enable: { allowed: true } } }],
  });
  getStatus.mockResolvedValueOnce(createStatus(skill)).mockResolvedValueOnce(
    createStatus({
      ...skill,
      eligible: false,
      missing: {
        bins: [],
        anyBins: ['claude', 'codex', 'opencode'],
        env: [],
        config: [],
        os: [],
      },
    }),
  );

  await expect(
    handlers.get('skills:setEnabled')?.(undefined, { id: 'coding-agent', enabled: true }),
  ).resolves.toMatchObject({
    skills: [
      {
        enabled: true,
        eligible: false,
        missing: { anyBins: ['claude', 'codex', 'opencode'] },
      },
    ],
  });
  expect(updateConfig).toHaveBeenCalledWith({ skillKey: 'coding-agent', enabled: true });
});

test('does not return the old switch state or admit a second mutation before native publication', async () => {
  let disabled = false;
  let publish!: () => void;
  const saved = new Promise<void>(resolve => {
    publish = resolve;
  });
  const skill = createSkill('openclaw-managed');
  const getStatus = vi.fn(async () => createStatus({ ...skill, disabled }));
  const updateConfig = vi.fn(async () => ({ ok: true }));
  const waitForEnabledStatus = vi.fn(async () => {
    await saved;
    return createStatus({ ...skill, disabled });
  });
  const deleteDirectory = vi.fn();
  registerSkillHandlers({
    skillService: {
      getStatus,
      updateConfig,
      waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory },
    installationService: new PluginInstallationService(),
  });
  const settled = vi.fn();
  const disabling = Promise.resolve(
    handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled: false }),
  ).then(settled);
  const deletion = handlers.get('skills:delete')?.(undefined, {
    id: skill.skillKey,
    source: skill.source,
  });
  await vi.waitFor(() => expect(waitForEnabledStatus).toHaveBeenCalledOnce());

  expect(settled).not.toHaveBeenCalled();
  expect(deleteDirectory).not.toHaveBeenCalled();
  expect(waitForEnabledStatus).toHaveBeenCalledWith(skill.skillKey, false, {
    source: skill.source, baseDir: skill.baseDir,
  });
  disabled = true;
  publish();
  await disabling;
  await deletion;

  expect(settled).toHaveBeenCalledWith(
    expect.objectContaining({
      success: true,
      skills: [expect.objectContaining({ enabled: false })],
    }),
  );
  expect(updateConfig).toHaveBeenCalledOnce();
  expect(deleteDirectory).toHaveBeenCalledOnce();
});

test('reports a saved setting as unconfirmed instead of returning a stale successful inventory', async () => {
  const skill = createSkill('openclaw-managed');
  const updateConfig = vi.fn(async () => ({ ok: true }));
  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
      updateConfig,
      waitForEnabledStatus: vi.fn().mockRejectedValue(new Error('Saved but not applied')),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled: false }),
  ).resolves.toMatchObject({ success: false, error: 'Saved but not applied' });
  expect(updateConfig).toHaveBeenCalledOnce();
});

test('preserves the saved-setting notice and offline state when confirmation disconnects', async () => {
  const skill = createSkill('openclaw-managed');
  const updateConfig = vi.fn(async () => ({ ok: true }));
  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
      updateConfig,
      waitForEnabledStatus: vi
        .fn()
        .mockRejectedValue(new SkillStateConfirmationError(new Error('Gateway not connected'))),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(
    handlers.get('skills:setEnabled')?.(undefined, { id: skill.skillKey, enabled: false }),
  ).resolves.toMatchObject({
    success: false,
    error: expect.stringMatching(/已保存|was saved/),
    gatewayOffline: true,
  });
  expect(updateConfig).toHaveBeenCalledOnce();
});

test('serializes opposite toggles for the same skill until each native state is confirmed', async () => {
  let disabled = false;
  const publications: Array<() => void> = [];
  const skill = createSkill('openclaw-managed');
  const getStatus = vi.fn(async () => createStatus({ ...skill, disabled }));
  const updateConfig = vi.fn(async () => ({ ok: true }));
  const waitForEnabledStatus = vi.fn(
    async (_id: string, enabled: boolean): Promise<GatewaySkillStatus> => {
      await new Promise<void>(resolve => {
        publications.push(() => {
          disabled = !enabled;
          resolve();
        });
      });
      return createStatus({ ...skill, disabled });
    },
  );
  registerSkillHandlers({
    skillService: {
      getStatus,
      updateConfig,
      waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  const disabling = handlers.get('skills:setEnabled')!(undefined, {
    id: skill.skillKey,
    enabled: false,
  });
  const enabling = handlers.get('skills:setEnabled')!(undefined, {
    id: skill.skillKey,
    enabled: true,
  });
  await vi.waitFor(() => expect(publications).toHaveLength(1));
  expect(updateConfig).toHaveBeenCalledExactlyOnceWith({
    skillKey: skill.skillKey,
    enabled: false,
  });
  publications[0]();
  await expect(disabling).resolves.toMatchObject({
    success: true,
    skills: [{ enabled: false }],
  });
  await vi.waitFor(() => expect(publications).toHaveLength(2));
  expect(updateConfig).toHaveBeenNthCalledWith(2, { skillKey: skill.skillKey, enabled: true });
  publications[1]();
  await expect(enabling).resolves.toMatchObject({
    success: true,
    skills: [{ enabled: true }],
  });

  expect(updateConfig).toHaveBeenCalledTimes(2);
  expect(waitForEnabledStatus.mock.calls).toEqual([
    [skill.skillKey, false, { source: skill.source, baseDir: skill.baseDir }],
    [skill.skillKey, true, { source: skill.source, baseDir: skill.baseDir }],
  ]);
});

test('releases the mutation lane after failed confirmation without replaying the saved write', async () => {
  let finishFirst!: () => void;
  const skill = createSkill('openclaw-managed');
  const getStatus = vi.fn(async () => createStatus(skill));
  const updateConfig = vi.fn(async () => ({ ok: true }));
  const waitForEnabledStatus = vi
    .fn()
    .mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        finishFirst = resolve;
      });
      throw new SkillStateConfirmationError(new Error('Gateway not connected'));
    })
    .mockResolvedValueOnce(createStatus(skill));
  registerSkillHandlers({
    skillService: {
      getStatus,
      updateConfig,
      waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  const disabling = handlers.get('skills:setEnabled')!(undefined, {
    id: skill.skillKey,
    enabled: false,
  });
  const enabling = handlers.get('skills:setEnabled')!(undefined, {
    id: skill.skillKey,
    enabled: true,
  });
  await vi.waitFor(() => expect(waitForEnabledStatus).toHaveBeenCalledOnce());
  expect(updateConfig).toHaveBeenCalledOnce();
  finishFirst();

  await expect(disabling).resolves.toMatchObject({
    success: false,
    gatewayOffline: true,
    error: expect.stringMatching(/已保存|was saved/),
  });
  await expect(enabling).resolves.toMatchObject({ success: true, skills: [{ enabled: true }] });
  expect(updateConfig.mock.calls).toEqual([
    [{ skillKey: skill.skillKey, enabled: false }],
    [{ skillKey: skill.skillKey, enabled: true }],
  ]);
  expect(waitForEnabledStatus).toHaveBeenCalledTimes(2);
});

test.each([false, true])('reads back the exact skill without repeating the write when a response was lost (%s)', async lostResponse => {
  vi.useFakeTimers();
  const skill = createSkill('openclaw-managed');
  const requestGateway = vi.fn(async (method: string) => {
    if (method === 'skills.status') return createStatus(skill);
    if (lostResponse) throw Object.assign(new Error('Request timed out'), {
      code: 'CLIENT_TIMEOUT', requestSent: true,
    });
    return { ok: true };
  });
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('Gateway disconnected'))
    .mockResolvedValueOnce(createStatus({
      ...skill,
      source: 'openclaw-workspace',
      baseDir: path.join(skill.baseDir, 'other'),
      disabled: true,
    }))
    .mockResolvedValueOnce(createStatus({ ...skill, disabled: true }));
  registerSkillHandlers({
    skillService: new OpenClawSkillService(
      () => ({ requestGateway }),
      () => ({ request }),
    ),
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });
  const switching = handlers.get('skills:setEnabled')!(undefined, {
    id: skill.skillKey,
    enabled: false,
  });

  await vi.advanceTimersByTimeAsync(1_000);

  await expect(switching).resolves.toMatchObject({ success: true, skills: [{ enabled: false }] });
  expect(requestGateway.mock.calls.map(call => call[0])).toEqual([
    'skills.status',
    'skills.update',
  ]);
  expect(request.mock.calls.map(call => call[0])).toEqual(['skills.status', 'skills.status', 'skills.status']);
});

test.each([
  { gatewayCode: 'INVALID_REQUEST' },
  { code: 'CLIENT_TIMEOUT', requestSent: false },
])('preserves native refusal or a write that did not dispatch (%j)', async evidence => {
  const skill = createSkill('openclaw-managed');
  const error = Object.assign(new Error('Native update rejected'), evidence);
  const waitForEnabledStatus = vi.fn();
  const updateConfig = vi.fn().mockRejectedValue(error);
  registerSkillHandlers({
    skillService: {
      getStatus: async () => createStatus(skill), updateConfig, waitForEnabledStatus,
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(handlers.get('skills:setEnabled')!(undefined, { id: skill.skillKey, enabled: false }))
    .resolves.toEqual({ success: false, error: error.message, gatewayOffline: false, failedStage: 'disabling' });
  expect(updateConfig).toHaveBeenCalledOnce();
  expect(waitForEnabledStatus).not.toHaveBeenCalled();
});

test('keeps an enabled skill enabled when unrelated requirements are missing', async () => {
  const skill = createSkill('openclaw-bundled', {
    eligible: false,
    missing: { bins: ['git'], env: [], config: ['tools.enabled'], os: [] },
  });
  registerSkillHandlers({
    skillService: {
      getStatus: vi.fn(async () => createStatus(skill)),
    } as unknown as OpenClawSkillService,
    skillFileService: { deleteDirectory: vi.fn() },
    installationService: new PluginInstallationService(),
  });

  await expect(handlers.get('skills:list')?.()).resolves.toMatchObject({
    skills: [{ enabled: true, eligible: false }],
  });
});

test.each([PluginInstallOrigin.CUSTOM, PluginInstallOrigin.MARKETPLACE])(
  'only relinquishes market ownership for a committed local skill replacement: %s',
  async origin => {
    const installationService = new PluginInstallationService();
    const forget = vi.fn();
    registerSkillHandlers({
      skillService: {
        getStatus: vi.fn(async () => createStatus(createSkill('openclaw-managed'))),
      } as unknown as OpenClawSkillService,
      skillFileService: {
        importPath: vi.fn(async () => ({ success: true, skillId: 'example' })),
        deleteDirectory: vi.fn(),
        getManagedSkillPath: () => 'C:/skills/example',
      },
      installationService,
      onMarketplacePluginDeleted: forget,
    });
    await installationService.install({
      operation: MarketplaceInstallOperation.INSTALL,
      origin,
      payload: { kind: PluginKind.SKILL, sourcePath: 'C:/source' },
    });
    if (origin === PluginInstallOrigin.CUSTOM)
      expect(forget).toHaveBeenCalledWith(PluginKind.SKILL, undefined, 'C:/skills/example');
    else expect(forget).not.toHaveBeenCalled();
  },
);
