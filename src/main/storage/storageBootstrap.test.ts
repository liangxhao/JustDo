import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { USER_DATA_DIRECTORY_NAME } from '../../shared/productMetadata';
import type { RepairHandoff } from '../repair/repairHandoff';
import { runStorageBootstrap } from './storageBootstrap';

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    setName: vi.fn(),
    getPath: vi.fn(),
    getVersion: vi.fn(),
    setPath: vi.fn(),
    requestSingleInstanceLock: vi.fn(),
    exit: vi.fn(),
  },
  mkdir: vi.fn(),
  lstat: vi.fn(),
  readLocator: vi.fn(),
  readMetadata: vi.fn(),
  readJournal: vi.fn(),
  readIdentity: vi.fn(),
  readDirectoryIdentity: vi.fn(),
  recoverInitialBinding: vi.fn(),
  assertCanonical: vi.fn(),
  parseBridge: vi.fn(),
  prepareBrowserAuthenticationTransport: vi.fn(),
  bridgeProfile: vi.fn(),
  setContext: vi.fn(),
  maintenance: vi.fn(),
  repairMaintenance: vi.fn(),
  repairEnvironment: vi.fn(),
  readRepairHandoff: vi.fn(),
  retireRepairHandoff: vi.fn(),
  assertStorageProcessesRetiredSync: vi.fn(),
  ensureRepairControl: vi.fn(),
  beginStartupVerification: vi.fn(),
  interruptedRepair: vi.fn(),
  application: vi.fn(),
}));
vi.mock('electron', () => ({ app: mocks.app }));
vi.mock('node:fs', () => ({
  default: { mkdirSync: mocks.mkdir, lstatSync: mocks.lstat },
}));
vi.mock('./relocationState', () => ({
  assertCanonicalDirectory: mocks.assertCanonical,
  readStorageLocator: mocks.readLocator,
  readStorageLocatorMetadata: mocks.readMetadata,
  readRelocationJournal: mocks.readJournal,
  readStorageRootIdentity: mocks.readIdentity,
  readStorageDirectoryIdentity: mocks.readDirectoryIdentity,
  recoverInitialStorageBinding: mocks.recoverInitialBinding,
  setStorageBootstrapContext: mocks.setContext,
  RelocationStage: { Cancelled: 'cancelled', Activated: 'activated', Committed: 'committed' },
  StorageRelocationFile: {
    Locator: 'storage-location.json',
    InitialBinding: 'storage-location.initializing.json',
    RootIdentity: 'storage-root.json',
    ControlDirectory: 'storage-relocation',
    Journal: 'active.json',
  },
}));
vi.mock('../clients/cli/transport/agentBridgeProtocol', () => ({
  parseAgentBridgeArgv: mocks.parseBridge,
  resolveAgentBridgeProfile: mocks.bridgeProfile,
}));
vi.mock('./storageMaintenance', () => ({ runStorageMaintenance: mocks.maintenance }));
vi.mock('./relocationProcessRetirement', () => ({
  assertStorageProcessesRetiredSync: mocks.assertStorageProcessesRetiredSync,
}));
vi.mock('../repair/repairEnvironment', () => ({ getRepairEnvironment: mocks.repairEnvironment }));
vi.mock('../repair/repairHandoff', async importOriginal => ({
  ...await importOriginal<typeof import('../repair/repairHandoff')>(),
  findRepairControlRoot: (root: string) => path.join(root, 'repair-mode'),
  readRepairHandoff: mocks.readRepairHandoff,
  retireRepairHandoff: mocks.retireRepairHandoff,
  ensureRepairControlRoot: mocks.ensureRepairControl,
  beginRepairStartupVerification: mocks.beginStartupVerification,
}));
vi.mock('../repair/repairModePaths', () => ({ hasInterruptedRepair: mocks.interruptedRepair }));
vi.mock('../repair/repairMaintenanceWindow', () => ({ runRepairMaintenanceWindow: mocks.repairMaintenance }));
vi.mock('../browser/authentication/browserAuthenticationTransport', () => ({
  prepareBrowserAuthenticationTransport: mocks.prepareBrowserAuthenticationTransport,
}));
vi.mock('../application', () => {
  mocks.application();
  return {};
});

const appData = path.resolve('storage-bootstrap-fixture');
const bootstrap = path.join(appData, USER_DATA_DIRECTORY_NAME);
const appVersion = '1.2.3';
const directoryIdentity = '1:2:3';

function repairRequest(overrides: Partial<RepairHandoff> = {}): RepairHandoff {
  return {
    version: 1,
    id: '903e9856-c97d-4828-930c-4165ec18cc24',
    language: 'zh',
    appVersion,
    profileIdentity: directoryIdentity,
    startedAt: Date.now(),
    cleanShutdown: true,
    processes: [{ pid: 1234, creationTime: 5678 }],
    plan: {
      id: 'b9943297-12af-4210-90ed-4fbd961676b6',
      targets: [{ kind: 'configuration', fingerprint: 'b'.repeat(64) }],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', '');
  vi.resetModules();
  vi.resetAllMocks();
  // Re-register the lazy entry so its side effect is observed independently per boot.
  vi.doMock('../application', () => {
    mocks.application();
    return {};
  });
  mocks.app.isPackaged = true;
  mocks.app.getPath.mockImplementation(name => (name === 'appData' ? appData : process.execPath));
  mocks.app.getVersion.mockReturnValue(appVersion);
  mocks.app.requestSingleInstanceLock.mockReturnValue(true);
  mocks.repairEnvironment.mockImplementation(() => mocks.app.isPackaged
    ? { runtimeRoot: path.resolve('packaged-runtime') } : undefined);
  mocks.readLocator.mockReturnValue(null);
  mocks.readMetadata.mockReturnValue(null);
  mocks.readJournal.mockReturnValue(null);
  mocks.readDirectoryIdentity.mockReturnValue(directoryIdentity);
  mocks.assertCanonical.mockImplementation(directory => directory);
  mocks.lstat.mockReturnValue(undefined);
  mocks.ensureRepairControl.mockImplementation(root => path.join(root, 'repair-mode'));
  mocks.parseBridge.mockReturnValue(null);
  vi.spyOn(process, 'chdir').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test('re-reads migration intent after obtaining the fixed lock and never opens a stale source profile', async () => {
  let locked = false;
  mocks.app.requestSingleInstanceLock.mockImplementation(() => {
    locked = true;
    return true;
  });
  mocks.lstat.mockImplementation(() => {
    if (locked) return {};
    return undefined;
  });
  mocks.readLocator.mockImplementation(() =>
    locked ? { profileId: 'profile', activeRoot: bootstrap, activeRootId: 'source-id' } : null,
  );
  mocks.readIdentity.mockReturnValue({ profileId: 'profile', rootId: 'source-id' });
  mocks.readJournal.mockImplementation(() => (locked ? { stage: 'requested' } : null));

  await runStorageBootstrap();

  expect(mocks.maintenance).toHaveBeenCalledWith({
    bootstrapRoot: bootstrap,
    initialError: undefined,
    dataPath: bootstrap,
  });
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.prepareBrowserAuthenticationTransport).not.toHaveBeenCalled();
  expect(mocks.app.setPath).toHaveBeenCalledWith(
    'sessionData',
    path.join(bootstrap, 'storage-relocation', 'maintenance-profile'),
  );
  expect(mocks.readJournal).toHaveBeenCalledOnce();
  expect(mocks.readLocator).toHaveBeenCalledOnce();
});

test.each([true, false])('re-reads the active root after a locator commits during lock handoff (packaged=%s)', async isPackaged => {
  mocks.app.isPackaged = isPackaged;
  const target = path.resolve('relocated-storage-fixture');
  let locked = false;
  mocks.app.requestSingleInstanceLock.mockImplementation(() => {
    locked = true;
    return true;
  });
  mocks.lstat.mockImplementation(filename => {
    if (locked && filename !== path.join(bootstrap, 'repair-mode')) return {};
    return undefined;
  });
  mocks.readLocator.mockImplementation(() =>
    locked ? { profileId: 'profile', activeRoot: target, activeRootId: 'target-id' } : null,
  );
  mocks.readIdentity.mockReturnValue({ profileId: 'profile', rootId: 'target-id' });
  mocks.readJournal.mockImplementation(() => (locked ? { stage: 'activated' } : null));

  await runStorageBootstrap();

  expect(mocks.maintenance).not.toHaveBeenCalled();
  expect(mocks.app.setPath).toHaveBeenCalledWith('userData', target);
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', target);
  if (isPackaged) expect(mocks.beginStartupVerification).toHaveBeenCalledBefore(mocks.application);
  expect(mocks.prepareBrowserAuthenticationTransport).toHaveBeenCalledBefore(mocks.application);
  expect(mocks.application).toHaveBeenCalledOnce();
});

test('the installation folder repair shortcut uses an isolated session before ordinary application import', async () => {
  const original = process.argv;
  process.argv = [...original, '--repair-mode'];
  try {
    await runStorageBootstrap();
  } finally {
    process.argv = original;
  }
  const controlRoot = path.join(bootstrap, 'repair-mode');
  expect(mocks.repairMaintenance).toHaveBeenCalledOnce();
  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledBefore(mocks.repairMaintenance);
  expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({
    controlRoot, dataRoot: bootstrap, validRecord: true,
  }));
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', path.join(controlRoot, 'window-profile'));
  expect(mocks.application).not.toHaveBeenCalled();
});

test.each([false, true])('a Windows development relaunch opens repair against its normal profile (isolated=%s)', async isolated => {
  mocks.app.isPackaged = false;
  const dataRoot = isolated ? path.resolve('repair-development-profile') : bootstrap;
  if (isolated) vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', dataRoot);
  const environment = { devServerUrl: 'http://localhost:32123/', runtimeRoot: path.resolve('development-runtime') };
  mocks.repairEnvironment.mockReturnValue(environment);
  const original = process.argv;
  process.argv = [...original, '--repair-mode'];
  try {
    await runStorageBootstrap();
  } finally {
    process.argv = original;
  }

  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledBefore(mocks.repairMaintenance);
  expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({
    environment, dataRoot, controlRoot: path.join(dataRoot, 'repair-mode'), allowOrphanGatewayProbe: isolated,
  }));
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', path.join(dataRoot, 'repair-mode', 'window-profile'));
  expect(mocks.application).not.toHaveBeenCalled();
  if (isolated) expect(mocks.setContext).not.toHaveBeenCalled();
});

test('a normal second launch resumes an authorized repair before opening the original profile', async () => {
  const controlRoot = path.join(bootstrap, 'repair-mode');
  mocks.lstat.mockImplementation(filename => filename === controlRoot ? {} : undefined);
  mocks.readRepairHandoff.mockReturnValue(repairRequest());

  await runStorageBootstrap();

  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledBefore(mocks.readRepairHandoff);
  expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({ controlRoot, dataRoot: bootstrap }));
  expect(mocks.retireRepairHandoff).not.toHaveBeenCalled();
  expect(mocks.application).not.toHaveBeenCalled();
});

test.each([
  { name: 'expired plan', overrides: { startedAt: 0 } },
  { name: 'previous application version', overrides: { appVersion: '1.2.2' } },
  { name: 'different data directory', overrides: { profileIdentity: '1:2:4' } },
  { name: 'failed shutdown', overrides: { cleanShutdown: false } },
])('ordinary startup retires a stale repair plan after checking its writers ($name)', async ({ overrides }) => {
  const request = repairRequest(overrides);
  mocks.readRepairHandoff.mockReturnValue(request);

  await runStorageBootstrap();

  expect(mocks.assertStorageProcessesRetiredSync).toHaveBeenCalledExactlyOnceWith(request.processes);
  expect(mocks.assertStorageProcessesRetiredSync).toHaveBeenCalledBefore(mocks.retireRepairHandoff);
  expect(mocks.retireRepairHandoff).toHaveBeenCalledExactlyOnceWith(path.join(bootstrap, 'repair-mode'), request.id);
  expect(mocks.retireRepairHandoff).toHaveBeenCalledBefore(mocks.application);
  expect(mocks.application).toHaveBeenCalledOnce();
  expect(mocks.repairMaintenance).not.toHaveBeenCalled();
});

test.each(['active writer', 'interrupted write'] as const)(
  'a stale repair plan retains the maintenance fence for an %s',
  async condition => {
    const request = repairRequest({ cleanShutdown: false });
    mocks.readRepairHandoff.mockReturnValue(request);
    if (condition === 'active writer') {
      mocks.assertStorageProcessesRetiredSync.mockImplementation(() => {
        throw new Error('The previous process is still running.');
      });
    } else {
      mocks.interruptedRepair.mockReturnValue(true);
    }

    await runStorageBootstrap();

    expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({ request }));
    expect(mocks.retireRepairHandoff).not.toHaveBeenCalled();
    expect(mocks.application).not.toHaveBeenCalled();
  },
);

test.each(['writers retired', 'retirement unconfirmed', 'handoff changed', 'repair interrupted'] as const)(
  'ordinary development startup handles a diagnostic-only handoff when %s', async outcome => {
    mocks.app.isPackaged = false;
    mocks.repairEnvironment.mockReturnValue({
      devServerUrl: 'http://localhost:32123/', runtimeRoot: path.resolve('development-runtime'),
    });
    const controlRoot = path.join(bootstrap, 'repair-mode');
    const request = { id: 'diagnostic-request', cleanShutdown: false, processes: [{ pid: 1234, creationTime: 5678 }] };
    mocks.readRepairHandoff.mockReturnValue(request);
    if (outcome === 'retirement unconfirmed') {
      mocks.assertStorageProcessesRetiredSync.mockImplementation(() => { throw new Error('The previous process is still running.'); });
    }
    if (outcome === 'handoff changed') {
      mocks.retireRepairHandoff.mockImplementation(() => { throw new Error('Repair handoff changed.'); });
    }
    if (outcome === 'repair interrupted') mocks.interruptedRepair.mockReturnValue(true);

    const startup = runStorageBootstrap();
    if (outcome === 'writers retired') expect(mocks.retireRepairHandoff).toHaveBeenCalledWith(controlRoot, request.id);
    await startup;

    if (outcome === 'writers retired') {
      expect(mocks.assertStorageProcessesRetiredSync).toHaveBeenCalledWith(request.processes);
      expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledBefore(mocks.assertStorageProcessesRetiredSync);
      expect(mocks.retireRepairHandoff).toHaveBeenCalledBefore(mocks.application);
      expect(mocks.application).toHaveBeenCalledOnce();
      expect(mocks.repairMaintenance).not.toHaveBeenCalled();
    } else {
      expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({ controlRoot, request }));
      expect(mocks.retireRepairHandoff).toHaveBeenCalledTimes(outcome === 'handoff changed' ? 1 : 0);
      expect(mocks.application).not.toHaveBeenCalled();
    }
  },
);

test.each([false, true])('an unreadable handoff fences ordinary startup only when recovery is pending (%s)', async interrupted => {
  mocks.readRepairHandoff.mockImplementation(() => { throw new Error('The handoff cannot be read.'); });
  mocks.interruptedRepair.mockReturnValue(interrupted);

  await runStorageBootstrap();

  if (interrupted) {
    expect(mocks.repairMaintenance).toHaveBeenCalledWith(expect.objectContaining({ validRecord: false, request: null }));
    expect(mocks.application).not.toHaveBeenCalled();
  } else {
    expect(mocks.repairMaintenance).not.toHaveBeenCalled();
    expect(mocks.application).toHaveBeenCalledOnce();
  }
});

test('does not open either profile if another process retains the bootstrap lock', async () => {
  mocks.app.requestSingleInstanceLock.mockReturnValue(false);

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(0);
  expect(mocks.prepareBrowserAuthenticationTransport).not.toHaveBeenCalled();
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
});

test('blocks bridge entry during migration without loading the normal application', async () => {
  mocks.parseBridge.mockReturnValue(['status']);
  mocks.lstat.mockReturnValue({});
  mocks.readLocator.mockReturnValue({
    profileId: 'profile',
    activeRoot: bootstrap,
    activeRootId: 'source-id',
  });
  mocks.readIdentity.mockReturnValue({ profileId: 'profile', rootId: 'source-id' });
  mocks.readJournal.mockReturnValue({ stage: 'copying' });

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(69);
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
});

test('passes the admitted data path to recovery when the migration record cannot be read', async () => {
  const target = path.resolve('relocated-profile-with-unreadable-journal');
  mocks.lstat.mockReturnValue({});
  mocks.readLocator.mockReturnValue({ activeRoot: target });
  mocks.readJournal.mockImplementation(() => { throw new SyntaxError('Invalid journal.'); });

  await runStorageBootstrap();

  expect(mocks.maintenance).toHaveBeenCalledWith({
    bootstrapRoot: bootstrap,
    dataPath: target,
    initialError: expect.objectContaining({ location: 'journal' }),
  });
  expect(mocks.application).not.toHaveBeenCalled();
});

test('the default development entry uses the same unmigrated Windows profile and fixed lock', async () => {
  mocks.app.isPackaged = false;

  await runStorageBootstrap();

  expect(mocks.application).toHaveBeenCalledOnce();
  expect(mocks.readLocator).not.toHaveBeenCalled();
  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(mocks.app.setPath).toHaveBeenCalledWith('userData', bootstrap);
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', bootstrap);
});

function relocatedDevelopment(target = path.resolve('relocated-development-fixture')) {
  mocks.app.isPackaged = false;
  mocks.lstat.mockReturnValue({});
  mocks.readLocator.mockReturnValue({ profileId: 'production', activeRoot: target, activeRootId: 'target' });
  mocks.readMetadata.mockReturnValue({ profileId: 'production', activeRoot: target, activeRootId: 'target' });
  mocks.readIdentity.mockImplementation(root => ({ profileId: 'production', rootId: root === target ? 'target' : 'source' }));
  mocks.readJournal.mockReturnValue({ stage: 'activated' });
  return target;
}

test('development opens the relocated profile before loading application', async () => {
  const target = relocatedDevelopment();
  mocks.application.mockImplementation(() => {
    expect(mocks.app.setPath).toHaveBeenCalledWith('userData', target);
    expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', target);
  });

  await runStorageBootstrap();

  expect(mocks.setContext).toHaveBeenCalledWith({ bootstrapRoot: bootstrap, activeRoot: target, singletonOwned: true });
  expect(mocks.application).toHaveBeenCalledOnce();
  expect(mocks.maintenance).not.toHaveBeenCalled();
});

test('development waits for offline cleanup even when the locator already points to the target', async () => {
  relocatedDevelopment();
  mocks.readJournal.mockReturnValue({ stage: 'source-retired' });

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(1);
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
  expect(process.chdir).not.toHaveBeenCalled();
});

test.each(['corrupt', 'unavailable-target'])('development never opens the retained source when location cannot be admitted (%s)', async reason => {
  const target = relocatedDevelopment();
  if (reason === 'corrupt') mocks.readLocator.mockImplementation(() => { throw new Error('Corrupt locator.'); });
  if (reason === 'missing') mocks.readLocator.mockReturnValue(null);
  if (reason === 'unavailable-target') mocks.readLocator.mockImplementation(() => {
    throw new Error(`Unavailable target: ${target}`);
  });

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(1);
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
});

test.each(['empty', 'owned'])('an explicit independent development profile stays isolated from broken production storage (%s)', async kind => {
  const independent = path.resolve('isolated-development-fixture');
  mocks.app.isPackaged = false;
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', independent);
  mocks.readLocator.mockImplementation(() => { throw new Error('Broken production locator.'); });
  mocks.readMetadata.mockImplementation(() => { throw new Error('Broken production locator metadata.'); });
  if (kind === 'owned') {
    mocks.lstat.mockReturnValue({});
    mocks.readIdentity.mockImplementation(root => ({ profileId: root === independent ? 'independent' : 'production', rootId: 'root' }));
  }

  await runStorageBootstrap();

  expect(mocks.app.setPath).toHaveBeenCalledWith('userData', independent);
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', independent);
  expect(mocks.readLocator).not.toHaveBeenCalled();
  expect(mocks.readJournal).not.toHaveBeenCalled();
  expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
  expect(mocks.application).toHaveBeenCalledOnce();
});

test.each(['bootstrap', 'retained-source', 'target'])('an explicit development path in the production profile follows the locator (%s)', async selected => {
  const target = relocatedDevelopment();
  const requested = selected === 'bootstrap' ? bootstrap : selected === 'target' ? target : path.resolve('retained-development-source');
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', requested);

  await runStorageBootstrap();

  expect(mocks.app.setPath).toHaveBeenLastCalledWith('sessionData', target);
  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
  expect(mocks.application).toHaveBeenCalledOnce();
});

test('an explicit development path to a missing locator target is never recreated as isolated data', async () => {
  const target = relocatedDevelopment();
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', target);
  mocks.lstat.mockImplementation(filename => {
    if (filename === path.join(target, 'storage-root.json')) return undefined;
    return {};
  });
  mocks.readLocator.mockImplementation(() => { throw new Error('Target unavailable.'); });

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(1);
  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
  expect(mocks.application).not.toHaveBeenCalled();
});

test.each(['target', 'retained-source'])('a missing bootstrap marker does not make the production %s an independent development profile', async selected => {
  const target = relocatedDevelopment();
  const requested = selected === 'target' ? target : path.resolve('retained-marker-fixture');
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', requested);
  mocks.lstat.mockImplementation(filename => {
    if (filename === path.join(bootstrap, 'storage-root.json')) return undefined;
    return {};
  });
  mocks.readJournal.mockReturnValue({ stage: 'copying' });

  await runStorageBootstrap();

  expect(mocks.app.exit).toHaveBeenCalledWith(1);
  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
});

test('an explicit bridge profile takes precedence over the development environment directory', async () => {
  const bridgeProfile = path.resolve('isolated-bridge-fixture');
  mocks.app.isPackaged = false;
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', path.resolve('unused-development-fixture'));
  mocks.parseBridge.mockReturnValue(['status']);
  mocks.bridgeProfile.mockReturnValue(bridgeProfile);

  await runStorageBootstrap();

  expect(mocks.app.setPath).toHaveBeenCalledWith('userData', bridgeProfile);
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', bridgeProfile);
  expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
  expect(mocks.application).toHaveBeenCalledOnce();
});

test('a development bridge without an explicit profile retains its independent development directory', async () => {
  const independent = path.resolve('independent-bridge-environment');
  mocks.app.isPackaged = false;
  vi.stubEnv('JUSTDO_DEV_USER_DATA_DIR', independent);
  mocks.parseBridge.mockReturnValue(['status']);
  mocks.readMetadata.mockImplementation(() => { throw new Error('Broken production metadata.'); });
  mocks.readLocator.mockImplementation(() => { throw new Error('Broken production locator.'); });

  await runStorageBootstrap();

  expect(mocks.app.setPath).toHaveBeenCalledWith('userData', independent);
  expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', independent);
  expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
  expect(mocks.application).toHaveBeenCalledOnce();
  expect(mocks.readLocator).not.toHaveBeenCalled();
});

test.each(['corrupt production locator', 'pending production migration'])(
  'keeps an explicit independent bridge profile isolated from %s',
  async scenario => {
    const independent = path.resolve('independent-profile-fixture');
    mocks.parseBridge.mockReturnValue(['status']);
    mocks.bridgeProfile.mockReturnValue(independent);
    mocks.lstat.mockReturnValue({});
    mocks.readIdentity.mockImplementation(root =>
      root === independent
        ? { profileId: 'independent-profile', rootId: 'independent-root' }
        : { profileId: 'production-profile', rootId: 'production-root' },
    );
    if (scenario === 'corrupt production locator')
      mocks.readLocator.mockImplementation(() => {
        throw new Error('Corrupt production locator.');
      });
    else {
      mocks.readLocator.mockReturnValue({
        profileId: 'production-profile',
        activeRoot: bootstrap,
        activeRootId: 'production-root',
      });
      mocks.readJournal.mockReturnValue({ stage: 'copying' });
    }

    await runStorageBootstrap();

    expect(mocks.app.setPath).toHaveBeenCalledWith('userData', independent);
    expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', independent);
    expect(mocks.application).toHaveBeenCalledOnce();
    expect(mocks.app.exit).not.toHaveBeenCalled();
    expect(mocks.maintenance).not.toHaveBeenCalled();
    expect(mocks.readLocator).not.toHaveBeenCalled();
    expect(mocks.readJournal).not.toHaveBeenCalled();
    expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
  },
);

test('preserves an unmigrated Windows profile without strict parsing or installing a relocation context', async () => {
  mocks.readLocator.mockImplementation(() => {
    throw new Error('Legacy alias would fail strict relocation checks.');
  });
  mocks.readIdentity.mockImplementation(() => {
    throw new Error('Legacy alias would fail strict relocation checks.');
  });

  await runStorageBootstrap();

  expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(mocks.application).toHaveBeenCalledOnce();
  expect(mocks.readLocator).not.toHaveBeenCalled();
  expect(mocks.readJournal).not.toHaveBeenCalled();
  expect(mocks.readIdentity).not.toHaveBeenCalled();
  expect(mocks.assertCanonical).not.toHaveBeenCalled();
  expect(mocks.setContext).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
});

test('preserves the original packaged non-Windows entry without probing or creating Windows storage controls', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' });
  try {
    await runStorageBootstrap();
    expect(mocks.application).toHaveBeenCalledOnce();
    expect(mocks.lstat).not.toHaveBeenCalled();
    expect(mocks.mkdir).not.toHaveBeenCalled();
    expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(mocks.setContext).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
});

test.each(['storage-root.json', 'storage-relocation'])(
  'does not restore an old source if the locator is missing but %s remains',
  async trace => {
    mocks.lstat.mockImplementation(filename => {
      if (filename === path.join(bootstrap, trace)) return {};
      return undefined;
    });
    mocks.readLocator.mockReturnValue(null);

    await runStorageBootstrap();

    expect(mocks.maintenance).toHaveBeenCalledWith({
      bootstrapRoot: bootstrap,
      initialError: expect.any(Error),
      dataPath: undefined,
    });
    expect(mocks.application).not.toHaveBeenCalled();
  },
);

test('an unresolved first binding never creates a relocation directory', async () => {
  mocks.recoverInitialBinding.mockImplementation(() => { throw new Error('Binding changed.'); });

  await expect(runStorageBootstrap()).rejects.toMatchObject({
    location: 'locator', path: path.join(bootstrap, 'storage-location.initializing.json'),
  });

  expect(mocks.mkdir).toHaveBeenCalledExactlyOnceWith(bootstrap, { recursive: true });
  expect(mocks.maintenance).not.toHaveBeenCalled();
  expect(mocks.application).not.toHaveBeenCalled();
});

test('an unreadable control probe is an error, never proof of a legacy profile', async () => {
  mocks.lstat.mockImplementation(() => {
    throw Object.assign(new Error('Denied.'), { code: 'EACCES' });
  });

  await expect(runStorageBootstrap()).rejects.toMatchObject({
    location: 'recovery',
    path: path.join(bootstrap, 'storage-relocation'),
    cause: { code: 'EACCES' },
  });

  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
});

test('never creates a maintenance leaf through an invalid control parent', async () => {
  const control = path.join(bootstrap, 'storage-relocation');
  mocks.lstat.mockImplementation(filename => {
    if (filename === control) return {};
    return undefined;
  });
  mocks.assertCanonical.mockImplementation(directory => {
    if (directory === control) throw new Error('Control directory is an alias.');
    return directory;
  });

  await expect(runStorageBootstrap()).rejects.toMatchObject({
    location: 'recovery',
    path: control,
    cause: { message: 'Control directory is an alias.' },
  });

  expect(mocks.mkdir.mock.calls.every(([directory]) => directory === bootstrap)).toBe(true);
  expect(mocks.app.setPath).not.toHaveBeenCalledWith(
    'userData',
    path.join(control, 'maintenance-profile'),
  );
  expect(mocks.application).not.toHaveBeenCalled();
  expect(mocks.maintenance).not.toHaveBeenCalled();
});
