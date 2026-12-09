'use strict';

// Capability: prevent provider/channel configuration from downloading or repairing plugins.
// Target: openclaw@2026.12.6 configured-plugin repair lifecycle.
// Scope: automatic startup/Doctor/update repair only; explicit plugin install/update remains available.
// Safety: preserve the discovered install records while returning no package-manager changes.
// Remove when: upstream exposes a host policy that disables configured-plugin package repair.

const fs = require('fs');
const path = require('path');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const {
  countOccurrences,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  replaceNamedFunction,
  writeIfChanged,
} = require('./_patch-utils.js');

const MARKER = 'RUNTIME_DISABLE_CONFIGURED_PLUGIN_AUTO_INSTALL_V2026_12_6';
const PATCH_MARKER_PATTERN = /(?:RUNTIME|JUSTDO)_DISABLE_CONFIGURED_PLUGIN_AUTO_INSTALL_V\d+_\d+_\d+/gu;
const FUNCTION_NAME = 'repairMissingPluginInstallsWithLease';
const NATIVE_CALLS = [
  'resolveConfiguredPluginInstallContext',
  'resolvePluginInstallTransactionRequest',
  'readPersistedInstalledPluginIndex',
  'hashStableJson',
  'resolveInstalledPluginIndexPolicyHash',
  'writePersistedInstalledPluginIndexInstallRecordsWithLease',
];
const CURRENT_RETURN_PATTERN =
  /return\s*\{\s*changes\s*:\s*\[\s*\]\s*,\s*warnings\s*:\s*\[\s*\]\s*,\s*records\s*:\s*persistedRecords\d*\s*\}\s*;/gu;
const LEGACY_RETURN_PATTERN =
  /return\s*\{\s*changes\s*:\s*\[\s*\]\s*,\s*warnings\s*:\s*\[\s*\]\s*,\s*records\s*\}\s*;/gu;

function replacementSource(includeMarker) {
  return [
    `async function ${FUNCTION_NAME}(params, lease) {`,
    '  const env = params.env ?? process.env;',
    '  const { persistedRecords } = await resolveConfiguredPluginInstallContext({',
    '    cfg: params.cfg,',
    '    env,',
    '    configuredPluginIds: params.pluginIds,',
    '    configuredChannelIds: params.channelIds,',
    '    blockedPluginIds: params.blockedPluginIds,',
    '    baselineRecords: params.baselineRecords',
    '  });',
    '  if (resolvePluginInstallTransactionRequest(params)?.cohort?.deferRecordPublication !== true && params.baselineRecords) {',
    '    const indexOptions = { config: params.cfg, env, filePath: lease.databasePath, lease };',
    '    if (params.beforePersistentEffect) {',
    '      const index = await readPersistedInstalledPluginIndex(indexOptions);',
    '      if (!index || hashStableJson(persistedRecords) !== hashStableJson(index.installRecords) ||',
    '          index.policyHash !== resolveInstalledPluginIndexPolicyHash(params.cfg, env)) {',
    '        await params.beforePersistentEffect();',
    '      }',
    '    }',
    '    await lease.assertOwned();',
    '    await writePersistedInstalledPluginIndexInstallRecordsWithLease(persistedRecords, indexOptions);',
    '  }',
    `  return { changes: [], warnings: [], records: persistedRecords };${includeMarker ? `/*${MARKER}*/` : ''}`,
    '}',
  ].join('\n');
}

function targets(runtimeDir) {
  return findFilesContaining(runtimeDir, [
    `async function ${FUNCTION_NAME}(`,
    'resolveConfiguredPluginInstallContext',
  ]);
}

function assertTargetMarkers(files) {
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    if ([...content.matchAll(PATCH_MARKER_PATTERN)].some(match => match[0] !== MARKER)) {
      throw new Error(
        `${filePath}: historical or partial configured plugin auto-install patch detected`,
      );
    }
  }
}

function assertTargetShape(runtimeDir, files) {
  const bundleTargets = files.filter(isGatewayBundlePath);
  const sourceTargets = files.filter(filePath => !isGatewayBundlePath(filePath));
  const bundleExists = fs.existsSync(path.join(runtimeDir, 'gateway-bundle.mjs'));
  if (bundleTargets.length !== (bundleExists ? 1 : 0)) {
    throw new Error(
      `configured plugin auto-install bundle target count is ${bundleTargets.length}, expected ${bundleExists ? 1 : 0}`,
    );
  }
  // The pristine package carries this lifecycle in both the shared command
  // chunk and the worker bundle. The final pruned runtime keeps only the
  // root Gateway bundle.
  const expectedSourceCount = bundleExists && sourceTargets.length === 0 ? 0 : 1;
  if (sourceTargets.length !== expectedSourceCount) {
    throw new Error(
      `configured plugin auto-install source target count is ${sourceTargets.length}, expected ${expectedSourceCount}`,
    );
  }
}

function findTargetFunctionSource(content, filePath) {
  const signature = `async function ${FUNCTION_NAME}(`;
  const signatureCount = countOccurrences(content, signature);
  if (signatureCount !== 1) {
    throw new Error(
      `${filePath}: configured plugin repair function count is ${signatureCount}, expected 1`,
    );
  }
  const functionStart = content.indexOf(signature);
  const parametersStart = functionStart + signature.length - 1;
  const parametersEnd = findMatchingDelimiter(
    content,
    parametersStart,
    '(',
    ')',
    `${filePath}: configured plugin repair parameters`,
  );
  let bodyStart = parametersEnd + 1;
  while (/\s/u.test(content[bodyStart] ?? '')) bodyStart += 1;
  const bodyEnd = findMatchingDelimiter(
    content,
    bodyStart,
    '{',
    '}',
    `${filePath}: configured plugin repair body`,
  );
  return content.slice(functionStart, bodyEnd + 1);
}

function replaceIdentifier(content, source, replacement) {
  const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return content.replace(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'gu'), replacement);
}

function isCanonicalGatewayFunction(functionSource) {
  let canonical = functionSource;
  for (const name of NATIVE_CALLS) {
    const names = new Set([...functionSource.matchAll(new RegExp(`\\b(${name}\\d*)\\s*\\(`, 'gu'))]
      .map(match => match[1]));
    if (names.size !== 1) return false;
    canonical = replaceIdentifier(canonical, [...names][0], name);
  }
  return canonicalHelper(canonical) === canonicalHelper(replacementSource(false));
}

function transform(content, filePath) {
  const functionSource = findTargetFunctionSource(content, filePath);
  const persistenceFunctionMatches = [
    ...functionSource.matchAll(
      /\b(writePersistedInstalledPluginIndexInstallRecordsWithLease\d*)\s*\(/gu,
    ),
  ];
  const markerCount = countOccurrences(functionSource, MARKER);
  const totalMarkerCount = countOccurrences(content, MARKER);
  const historicalMarkerCount = [...content.matchAll(PATCH_MARKER_PATTERN)].filter(
    match => match[0] !== MARKER,
  ).length;
  const currentReturnCount = [...functionSource.matchAll(CURRENT_RETURN_PATTERN)].length;
  const legacyReturnCount = [...functionSource.matchAll(LEGACY_RETURN_PATTERN)].length;
  const gatewayBundle = isGatewayBundlePath(filePath);

  if (gatewayBundle && markerCount === 1 && totalMarkerCount === 1 && historicalMarkerCount === 0) {
    const normalized = content.replace(`/*${MARKER}*/`, '');
    const normalizedFunction = findTargetFunctionSource(normalized, filePath);
    if (
      isCanonicalGatewayFunction(normalizedFunction)
    ) {
      return normalized;
    }
  }
  if (
    !gatewayBundle &&
    functionSource === replacementSource(true) &&
    totalMarkerCount === 1 &&
    historicalMarkerCount === 0
  ) {
    return content;
  }
  if (
    gatewayBundle &&
    markerCount === 0 &&
    totalMarkerCount === 0 &&
    historicalMarkerCount === 0 &&
    isCanonicalGatewayFunction(functionSource)
  ) {
    return content;
  }
  if (
    currentReturnCount > 0 ||
    legacyReturnCount > 0 ||
    markerCount > 0 ||
    totalMarkerCount > 0 ||
    historicalMarkerCount > 0
  ) {
    throw new Error(
      `${filePath}: historical or partial configured plugin auto-install patch detected`,
    );
  }
  if (persistenceFunctionMatches.length !== 1) {
    throw new Error(
      `${filePath}: configured plugin install-record writer count is ${persistenceFunctionMatches.length}, expected 1`,
    );
  }
  if (gatewayBundle || NATIVE_CALLS.some(name => !functionSource.includes(`${name}(`)) ||
      !functionSource.includes('?.cohort?.deferRecordPublication') ||
      !functionSource.includes('.databasePath') || !functionSource.includes('.assertOwned()')) {
    throw new Error(`${filePath}: native configured plugin index publication changed`);
  }

  return replaceNamedFunction(
    content,
    FUNCTION_NAME,
    replacementSource(true),
    'configured plugin auto-install repair',
  );
}

function applyPatch(runtimeDir) {
  const files = targets(runtimeDir);
  assertTargetShape(runtimeDir, files);
  assertTargetMarkers(files);
  const plans = files.map(filePath => {
    const original = fs.readFileSync(filePath, 'utf8');
    const updated = transform(original, filePath);
    const current = updated === original || (isGatewayBundlePath(filePath) &&
      updated === original.replace(`/*${MARKER}*/`, ''));
    return { filePath, original, updated, current };
  });
  if (plans.some(plan => plan.current) && plans.some(plan => !plan.current))
    throw new Error('Mixed pristine and patched configured plugin auto-install targets');
  return plans.filter(plan => writeIfChanged(plan.filePath, plan.original, plan.updated))
    .map(plan => path.relative(runtimeDir, plan.filePath));
}

function verifyPatch(runtimeDir) {
  const files = targets(runtimeDir);
  assertTargetShape(runtimeDir, files);
  assertTargetMarkers(files);
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (transform(content, filePath) !== content) {
      throw new Error(`${filePath}: configured plugin auto-install guard is missing`);
    }
  }
}

module.exports = {
  applyPatch,
  verifyPatch,
  __testing: { MARKER, replacementSource, transform },
};
