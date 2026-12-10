'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Preserve native module identity between the Gateway bundle and dynamically loaded SDKs. */
function createSharedSdkModulesPlugin(runtimeDir, esbuild) {
  const runtimeRoot = fs.realpathSync(runtimeDir);
  const entries = [
    'secret-input-runtime',
    'reply-runtime',
    'session-visibility',
    'plugin-runtime',
    'gateway-method-runtime',
    'agent-harness-runtime',
  ].map(name => {
    const entry = path.join(runtimeRoot, 'dist', 'plugin-sdk', `${name}.js`);
    if (!fs.existsSync(entry)) throw new Error(`Missing native ${name} SDK entry.`);
    return entry;
  });
  // Locate the pinned SDK's native state owners through its dependency graph.
  // Pure helpers remain bundled; config/auth/authorization state must have one owner.
  const analysis = esbuild.buildSync({
    absWorkingDir: runtimeRoot,
    entryPoints: entries,
    outdir: path.join(runtimeRoot, '.shared-sdk-analysis'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const ownerContracts = [
    'getActiveSecretsRuntimeConfigSnapshot',
    'isSecretOwnerAvailable',
    // Degradation classification uses instanceof across the bundle/SDK boundary.
    'isSecretResolutionError',
    'getRuntimeConfigSnapshot',
    'getRuntimeAuthProfileStoreCredentialsRevision',
    'getAuthoredConfigSecretRef',
    // Target config snapshots publish identity through these two native stores.
    'getRuntimeConfigCapture',
    'runtimeConfigPublication',
    'getRetainedLegacyDefaultAgentId',
    'getPublishedConfigRuntimeEnvState',
    'clearExecutablePathCache',
    // Auth snapshots cross these cache, ownership, transaction and error boundaries.
    'closeAuthProfileReadPool',
    'resolveSharedAuthStoreOwnership',
    'registerFreshSharedAuthStoreHandoff',
    'markAuthProfileMigrationRequired',
    'loadPersistedAuthProfileStoreAtDatabasePath',
    // Webchat peer continuations carry opaque host-issued authorities. Issuance
    // and validation must use the same native WeakSet across bundle/SDK graphs.
    'createAdmittedRunOperatorAuthority',
    // Admitted contexts retain an exact-owner private slot before they freeze.
    'prepareGatewayContextBindingOwner',
    // Nested peer runs and lazy compaction must detach/inherit the same writer
    // scope. A second AsyncLocalStorage would leave the caller's fence active.
    'captureOwnedTranscriptWriteAssertion',
    // The target separates the shared transcript carrier from its assertion facade.
    'runWithoutOwnedSessionTranscriptWrites',
    // Scoped grants must be issued and checked by the same module instance.
    'registerScopedSessionAccessProvider',
    // v10.4 request-scope helpers are stateless views over the execution frame.
    // Keep those helpers bundled; share the actual frame/class owners below.
    'getPluginRuntimeExecutionFrame',
    'createPluginExecutionFrame',
    // A dynamically loaded harness must attach within the host's admitted caller scope.
    'getGatewayToolCallerIdentity',
    // Caller-scoped tool wrappers copy branded metadata and retain receipt authority.
    'wrapAgentToolExecutionContext',
    'copyPluginToolMeta',
    'copyAgentToolAvailability',
    'copyChannelAgentToolMeta',
    'copyCodeModeControlToolIdentity',
    'copyToolTerminalPresentation',
    'readToolExecutionRefusal',
    'getInternalToolExecutionPreparer',
    'composeSessionSourceAssertion',
  ];
  const publishedDeclarations = {
    getRuntimeAuthProfileStoreCredentialsRevision:
      'const getRuntimeAuthProfileStoreCredentialsRevision=()=>runtimeAuthStoreCredentialsRevision;',
    runtimeConfigPublication: 'const runtimeConfigPublication={};',
    prepareGatewayContextBindingOwner:
      'const{gatewayContextBindingOwnerKey,GatewayContextBindingOwner}=resolveGlobalSingleton(Symbol.for(`openclaw.gatewayContextBindingOwner`)',
  };
  const inputs = Object.keys(analysis.metafile.inputs).map(input => {
    const absolute = fs.realpathSync(path.resolve(runtimeRoot, input));
    return { absolute, content: fs.readFileSync(absolute, 'utf8') };
  });
  const shared = new Map();
  for (const contract of ownerContracts) {
    // Match the native declaration rather than the re-export facade.
    const declaration = publishedDeclarations[contract] ?? `function ${contract}(`;
    const matches = inputs.filter(input => input.content.includes(declaration));
    if (matches.length !== 1)
      throw new Error(`Expected one native SDK state owner for ${contract}.`);
    const input = matches[0].absolute;
    const absolute = fs.realpathSync(path.resolve(runtimeRoot, input));
    const relative = path.relative(runtimeRoot, absolute);
    if (!relative.startsWith(`dist${path.sep}`) || relative.split(path.sep).includes('..')) {
      throw new Error('Native SDK dependency escaped the runtime dist directory.');
    }
    shared.set(absolute, `./${relative.replaceAll(path.sep, '/')}`);
  }
  return {
    name: 'openclaw-shared-sdk-modules',
    setup(build) {
      build.onResolve({ filter: /^\.{1,2}[/\\]/ }, args => {
        const candidate = path.resolve(args.resolveDir, args.path);
        if (!fs.existsSync(candidate)) return null;
        const externalPath = shared.get(fs.realpathSync(candidate));
        return externalPath ? { path: externalPath, external: true } : null;
      });
    },
  };
}

module.exports = { createSharedSdkModulesPlugin };
