'use strict';

// Capability: pass app-proven Python settings to native shell tools.
// Target: openclaw@2026.12.10 blocks PIP_CONFIG_FILE and PYTHONUSERBASE.
// Scope: host and native hook relay copies of the inherited environment sanitizer.
// Safety: only exact inherited values are restored and provenance stays private.
// Remove when: the sanitizer supports a trusted value-bound allow-list.

const path = require('node:path');
const {
  assertCurrentPatchContract, findFilesContaining, findMatchingDelimiter,
  isGatewayBundlePath, readRuntimeTextFile, replaceUnique, writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');

const CONTRACT = 'RUNTIME_MANAGED_PYTHON_ENV_V2026_12_10';
const OWNERS = [
  'dist/host-env-security-DjQWeT2Y.mjs',
  'dist/native-hook-relay/host-env-security-BMec1MzZ.mjs',
];
const ENTRY = 'function sanitizeHostExecEnvWithDiagnostics(';
const BASE = 'function sanitizeHostExecEnvWithDiagnostics(e){const t=e?.baseEnv??process.env;';
const RETURN = 'return{env:markOpenClawExecEnv(n),';

function readManagedPythonSetting(base, name, proof) {
  if (!Object.hasOwn(base, name) || !Object.hasOwn(base, proof)) return undefined;
  const value = base[name];
  return typeof value === 'string' && value.length > 0 && value === base[proof]
    ? value : undefined;
}

function verifySource(source, file) {
  assertCurrentPatchContract(source, CONTRACT, file, !isGatewayBundlePath(file));
  verifyNativeSupportBindings(source, readManagedPythonSetting.toString(), findMatchingDelimiter);
  const owner = source.indexOf(ENTRY);
  const open = source.indexOf('{', owner);
  const end = findMatchingDelimiter(source, open, '{', '}', file);
  const body = source.slice(open, end);
  const capture = source.slice(owner, end).match(/^function sanitizeHostExecEnvWithDiagnostics\(([\w$]+)\)\s*\{\s*const ([\w$]+)\s*=\s*\1\?\.baseEnv\s*\?\?\s*process\.env;\s*const managedPip = readManagedPythonSetting\(\2, "PIP_CONFIG_FILE", "JUSTDO_MANAGED_PIP_CONFIG_FILE"\);\s*const managedUserBase = readManagedPythonSetting\(\2, "PYTHONUSERBASE", "JUSTDO_MANAGED_PYTHON_USER_BASE"\);/u);
  const restore = body.match(/if \(managedPip !== void 0\) ([\w$]+)\.PIP_CONFIG_FILE = managedPip;\s+if \(managedUserBase !== void 0\) \1\.PYTHONUSERBASE = managedUserBase;/u);
  const erase = body.match(/for \(const ([\w$]+) of Object\.keys\(([\w$]+)\)\) \{\s+const ([\w$]+) = \1\.toUpperCase\(\);\s+if \(\3 === "JUSTDO_MANAGED_PIP_CONFIG_FILE" \|\| \3 === "JUSTDO_MANAGED_PYTHON_USER_BASE"\) delete \2\[\1\];\s+\}/u);
  const returned = body.match(/\breturn\s*\{\s*env:\s*markOpenClawExecEnv\d*\(([\w$]+)\),\s*rejectedOverrideBlockedKeys:[^{}]+\}\s*;?\s*$/u);
  const adjacent = (first, second) => {
    const after = first.index + first[0].length;
    return after <= second.index && body.slice(after, second.index).trim() === '';
  };
  if (!capture || !restore || !erase || !returned || erase[2] !== restore[1] || returned[1] !== restore[1] ||
      !adjacent(restore, erase) || !adjacent(erase, returned) ||
      !/["`']PIP_CONFIG_FILE["`'],/u.test(source) ||
      !/["`']PYTHONUSERBASE["`'],/u.test(source)) {
    throw new Error(`${file}: managed Python sanitizer contract is incomplete`);
  }
}

function processTargets(runtimeDir, verify) {
  const files = findFilesContaining(runtimeDir, ENTRY);
  const bundle = files.find(isGatewayBundlePath);
  assertTargetPaths(runtimeDir, files, [...OWNERS, ...(bundle ? ['gateway-bundle.mjs'] : [])], ENTRY);
  const plans = files.map(file => {
    const before = readRuntimeTextFile(file);
    if (verify || bundle || before.includes(CONTRACT)) {
      verifySource(before, file);
      return { file, before, after: before };
    }
    assertCurrentPatchContract(before, CONTRACT, file, false);
    let after = replaceUnique(before, ENTRY,
      `\n// ${CONTRACT}\n${readManagedPythonSetting.toString()}\n${ENTRY}`, file);
    after = replaceUnique(after, BASE, [
      BASE,
      '\tconst managedPip = readManagedPythonSetting(t, "PIP_CONFIG_FILE", "JUSTDO_MANAGED_PIP_CONFIG_FILE");',
      '\tconst managedUserBase = readManagedPythonSetting(t, "PYTHONUSERBASE", "JUSTDO_MANAGED_PYTHON_USER_BASE");',
    ].join('\n'), file);
    after = replaceUnique(after, RETURN, [
      '\tif (managedPip !== void 0) n.PIP_CONFIG_FILE = managedPip;',
      '\tif (managedUserBase !== void 0) n.PYTHONUSERBASE = managedUserBase;',
      '\tfor (const key of Object.keys(n)) {',
      '\t\tconst upper = key.toUpperCase();',
      '\t\tif (upper === "JUSTDO_MANAGED_PIP_CONFIG_FILE" || upper === "JUSTDO_MANAGED_PYTHON_USER_BASE") delete n[key];',
      '\t}',
      RETURN,
    ].join('\n'), file);
    verifySource(after, file);
    return { file, before, after };
  });
  if (plans.some(({ before, after }) => before === after) &&
      plans.some(({ before, after }) => before !== after)) {
    throw new Error('Mixed pristine and patched Python sanitizers');
  }
  return plans.flatMap(({ file, before, after }) =>
    writeIfChanged(file, before, after) ? [path.relative(runtimeDir, file)] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
