import { StartupCompatibilityErrorCode } from '../../shared/app/startup/versionPolicy';
import { NATIVE_RELOCATION_FAILURE_DETAILS, nativeRelocationSourceCodes } from './relocationNativeFailure';
import { NATIVE_RELOCATION_PLUGINS } from './relocationNativePlugins';

/** Runs only in the admitted bundled Node; native owners retain all SQL and lease authority. */
export const NATIVE_RELOCATION_SOURCE = String.raw`
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const input = JSON.parse(process.argv[1]);
const { identity, contract, profileRoot, stateDir, configPath, snapshotDir } = input;
const cancelled = new AbortController();
let releasing = false;
let check;
process.on('message', value => {
  if (value?.type === 'release') releasing = true;
  else if (value?.type === 'abort') cancelled.abort(new Error('Relocation custody was aborted.'));
  else if (value?.type === 'check' && typeof value.id === 'string') check = value.id;
});
process.on('disconnect', () => cancelled.abort(new Error('Relocation custody lost its parent.')));
if (!process.connected || globalThis.storageOwnerAbortedBeforeStart)
  cancelled.abort(new Error('Relocation custody was interrupted before admission.'));
const current = () => cancelled.signal.throwIfAborted();
const send = value => { if (process.connected) process.send(value); };
const hash = value => createHash('sha256').update(value).digest('hex');
assert.equal(fs.realpathSync.native(process.execPath), fs.realpathSync.native(identity.executable));
assert.equal(hash(fs.readFileSync(path.join(identity.runtimeRoot, 'runtime-patch-manifest.json'))), identity.manifestSha256);
assert.equal(process.env.OPENCLAW_STATE_DIR, stateDir);
assert.equal(process.env.OPENCLAW_CONFIG_PATH, configPath);
const owners = new Map();
const native = async (role, symbol) => {
  current();
  const entry = contract.modules[role];
  assert.ok(entry?.exports[symbol], 'Relocation native owner is not admitted.');
  let module = owners.get(role);
  if (!module) {
    const file = path.join(identity.runtimeRoot, entry.path);
    assert.equal(hash(fs.readFileSync(file)), entry.sha256, 'Relocation native owner bytes changed.');
    module = await import(pathToFileURL(file).href);
    owners.set(role, module);
  }
  current();
  assert.equal(typeof module[entry.exports[symbol]], 'function');
  return module[entry.exports[symbol]];
};
${NATIVE_RELOCATION_PLUGINS}
${NATIVE_RELOCATION_FAILURE_DETAILS}
const sourceFailureCodes = new Set(${JSON.stringify(nativeRelocationSourceCodes)});
const requireSource = (condition, code, cause, path) => {
  if (!condition) throw Object.assign(new Error('Source migration check failed.', { cause }), { code, path });
};
const emptyNativeList = value => value == null || (Array.isArray(value) && value.length === 0);
const relativeOwned = filename => {
  const relative = path.relative(profileRoot, path.resolve(filename));
  requireSource(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
    'native-source-external');
  return relative;
};
let closeAgents;
let closeState;
let failure;
const readConfig = () => {
  try { return fs.readFileSync(configPath); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
};
try {
  const configBytes = readConfig();
  let cfg = {};
  if (configBytes) {
    try { cfg = createRequire(path.join(identity.runtimeRoot, 'package.json'))('json5').parse(configBytes.toString('utf8')); }
    catch (error) { requireSource(false, 'native-source-config', error); }
  }
  const assertConfig = () => {
    const actual = readConfig();
    requireSource(configBytes ? actual?.equals(configBytes) : actual === undefined, 'native-source-changed');
  };
  closeAgents = await native('agentLifecycle', 'closeOpenClawAgentDatabasesAsync');
  closeState = await native('stateLifecycle', 'closeOpenClawStateDatabaseAsync');
  const lock = await native('maintenanceLock', 'withDoctorSqliteMaintenanceLock');
  const readScope = await native('readScope', 'withSqliteReadOnlyWorkerScope');
  await readScope(async () => lock({ env: process.env, operation: 'data directory relocation', run: async authority => {
    const preflight = await native('preflight', 'prepareDoctorDatabasePreflight');
    const report = await preflight({ cfg, preserveSourceArtifacts: true });
    const discovery = report.agentDatabaseMigrationDiscovery?.discovery;
    // Use the native report to identify owned sources. Target preparation decides readiness.
    requireSource([
      report.indeterminate, report.agentRefusals, discovery?.failures, discovery?.unverifiedTargets,
    ].every(emptyNativeList), 'native-source-inventory', undefined,
      report.indeterminate?.[0]?.path ?? report.agentRefusals?.[0]?.paths?.[0] ?? discovery?.unverifiedTargets?.[0]?.path);
    const statePath = (await native('paths', 'resolveOpenClawStateSqlitePath'))(process.env);
    const credentialsPath = (await native('clientCredentialPaths', 'resolveClientCredentialStorePath'))(process.env);
    const quarantinePath = (await native('storagePaths', 'resolveQuarantineStorePath'))(process.env);
    requireSource(fs.existsSync(statePath) || !discovery?.targets?.length, 'native-source-inventory');
    const readIdentity = await native('clientCredentialIdentity', 'readClientCredentialFileIdentity');
    const credentialFile = readIdentity(credentialsPath);
    const sourceSharedFile = credentialFile ? readIdentity(statePath) : null;
    const credentialGeneration = () => {
      const stat = fs.statSync(credentialsPath, { bigint: true, throwIfNoEntry: false });
      return stat ? [String(stat.mtimeNs), String(stat.size)] : null;
    };
    const capturedCredentialGeneration = credentialGeneration();
    const files = [...new Set([...(discovery?.targets ?? []).map(row => row.path),
      ...[statePath, quarantinePath, credentialsPath].filter(file => fs.existsSync(file))])];
    const identities = files.map(file => {
      relativeOwned(file);
      const real = fs.realpathSync.native(file);
      relativeOwned(real);
      const stat = fs.lstatSync(file, { bigint: true });
      requireSource(stat.isFile() && stat.nlink === 1n, 'native-source-inventory', undefined, file);
      return { file, real, dev: stat.dev, ino: stat.ino };
    });
    const assertSources = () => {
      current(); authority.assertCurrent(); assertConfig();
      const generation = credentialGeneration();
      requireSource(generation?.[0] === capturedCredentialGeneration?.[0] &&
        generation?.[1] === capturedCredentialGeneration?.[1], 'native-source-changed');
      for (const row of identities) {
        const stat = fs.lstatSync(row.file, { bigint: true });
        requireSource(stat.isFile() && stat.nlink === 1n && stat.dev === row.dev && stat.ino === row.ino &&
          fs.realpathSync.native(row.file) === row.real, 'native-source-changed', undefined, row.file);
      }
    };
    const protect = async maintenance => {
      const assertHeld = () => { assertSources(); maintenance?.assertOwned(); };
      const plugins = await inspectManagedPluginRelocation(cfg);
      const snapshot = await native('snapshot', 'createVerifiedSqliteSnapshot');
      const sanitizer = await native('sanitizer', 'sanitizeOpenClawStateLeaseRows');
      const replacements = {};
      const excluded = [];
      assertHeld();
      for (const [index, file] of files.entries()) {
        const target = path.join(snapshotDir, String(index) + '.sqlite');
        const saved = await snapshot({ sourcePath: file, targetPath: target, preserveRowIds: true,
          ...(file === credentialsPath ? {} : { transform: sanitizer }), beforePublish: assertHeld });
        assertHeld();
        assert.equal(saved.path, target);
        replacements[relativeOwned(file)] = target;
        for (const suffix of ['-wal', '-shm', '-journal']) excluded.push(relativeOwned(file + suffix));
      }
      const paths = (await native('gatewayPaths', 'resolveGatewayLockPaths'))(process.env);
      for (const file of [paths.configLockPath, paths.stateLockPath, paths.ownerLockPath]) {
        const relative = path.relative(profileRoot, file);
        if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) excluded.push(relative);
      }
      assertHeld();
      plugins.assertLinks();
      send({ type: 'held', identity: { runtimeBuildId: identity.runtimeBuildId },
        replaceFiles: replacements, excludeRelativePaths: excluded,
        ...(sourceSharedFile ? { sourceSharedFile } : {}),
        managedPlugins: { paths: plugins.paths, peers: plugins.peers } });
      await new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          try {
            // Native owners maintain their leases while we wait for a request.
            if (check === undefined && !releasing) { current(); return; }
            assertHeld();
            plugins.assertLinks();
            if (check !== undefined) {
              send({ type: 'healthy', id: check });
              check = undefined;
            }
            if (releasing) { clearInterval(timer); resolve(); }
          } catch (error) { clearInterval(timer); reject(error); }
        }, 100);
      });
    };
    assertSources();
    if (fs.existsSync(statePath)) {
      const lease = await native('lease', 'withAgentDatabaseMaintenanceLease');
      await lease({ env: process.env, schemaPolicy: 'existing', processBound: true }, protect);
    } else await protect();
  }}), { signal: cancelled.signal, deadlineOwnedByCaller: true });
} catch (error) { failure = error; }
finally {
  for (const close of [closeAgents, closeState]) {
    try { await close?.(); }
    catch (error) { failure ??= error; }
  }
}
if (failure || !releasing || cancelled.signal.aborted) {
  const unsupported = failure?.code === 'gateway.maintenance_required' && failure.kind === 'newer-schema';
  const code = unsupported ? ${JSON.stringify(StartupCompatibilityErrorCode.NativeSchemaUnsupported)}
    : sourceFailureCodes.has(failure?.code) ? failure.code : undefined;
  const file = unsupported ? failure.incompatibleDatabases?.[0]?.path
    : code === 'native-source-config' ? configPath : failure?.path;
  send({ type: 'failure', ...relocationNativeFailureDetails(failure, [profileRoot, snapshotDir], code, file) });
  process.exitCode = 1;
} else send({ type: 'released' });
if (process.connected) process.disconnect();
`;
