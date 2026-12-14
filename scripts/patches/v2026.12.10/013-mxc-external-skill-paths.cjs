'use strict';

// Capability: expose the prepared external skill path to the Windows MXC agent.
// Target: OpenClaw 2026.12.10 sandbox skill prompt and read-path projection.
// Scope: shared read/write MXC workspaces and their materialized runtime skills.
// Safety: leave native skill resource mounts and non-MXC projections in place.
// Remove when: the native backend can supply its own materialized skill read path.

const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  countOccurrences,
  findMatchingDelimiter,
  isGatewayBundlePath,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');

const MARKER = 'RUNTIME_MXC_EXTERNAL_SKILL_RUNTIME_PATHS_V2026_12_10';
const SOURCE = 'dist/sandbox-skills-BP0Wy6LH.mjs';
const OWNER = 'function resolveSandboxSkillRuntimeInputs(e) {';
const DECLARATION = 'const n = ';
const NATIVE_EXPRESSION =
  'e.sandbox.workspaceAccess === "rw" && e.sandbox.skillsWorkspaceDir && e.sandbox.containerWorkdir ? ' +
  'containerJoin(e.sandbox.containerWorkdir, ...MATERIALIZED_SANDBOX_SKILLS_WORKSPACE_PARTS) : ' +
  'e.sandbox.containerWorkdir ?? t';
const MXC_EXPRESSION =
  'e.sandbox.backendId === "mxc" && e.sandbox.workspaceAccess === "rw" && e.sandbox.skillsWorkspaceDir ? ' +
  'e.sandbox.skillsWorkspaceDir.replace(/\\\\/g, "/")';
const NATIVE_SOURCE = 'e.sandbox.workspaceAccess===`rw`&&e.sandbox.skillsWorkspaceDir&&e.sandbox.containerWorkdir?' +
  'containerJoin(e.sandbox.containerWorkdir,...MATERIALIZED_SANDBOX_SKILLS_WORKSPACE_PARTS):' +
  'e.sandbox.containerWorkdir??t';
const ORIGINAL = 'const n=' + NATIVE_SOURCE + ';';
const CURRENT = DECLARATION + MXC_EXPRESSION + ' /*' + MARKER + '*/ : ' + NATIVE_SOURCE + ';';

function bundleSpellings(content) {
  // Normalize only the retained resolver. esbuild disambiguates its local
  // bindings as well as containerJoin in the full Gateway bundle.
  const owners = [...content.matchAll(/function resolveSandboxSkillRuntimeInputs\d*\(e\d*\) \{/gu)];
  if (owners.length !== 1) return '';
  const start = owners[0].index;
  const open = start + owners[0][0].length - 1;
  const end = findMatchingDelimiter(content, open, '{', '}', 'MXC skill runtime inputs');
  return content.slice(start, end + 1)
    .replace(/function resolveSandboxSkillRuntimeInputs\d*\(e\d*\) \{/g, OWNER)
    .replace(/\b([ent])\d+\b/gu, '$1')
    .replace(/\.workspaceAccess === `rw`/gu, '.workspaceAccess === "rw"')
    .replace(
      /containerJoin\d+\(e\.sandbox\.containerWorkdir, \.\.\.MATERIALIZED_SANDBOX_SKILLS_WORKSPACE_PARTS/g,
      'containerJoin(e.sandbox.containerWorkdir, ...MATERIALIZED_SANDBOX_SKILLS_WORKSPACE_PARTS',
    );
}

function inspect(content, filePath) {
  assertCurrentPatchContract(content, MARKER, filePath, false);
  const bundle = isGatewayBundlePath(filePath);
  const normalized = bundle ? bundleSpellings(content) : content;
  const current = bundle ? DECLARATION + MXC_EXPRESSION + ' : ' + NATIVE_EXPRESSION + ';' : CURRENT;
  const owners = countOccurrences(normalized, bundle ? OWNER : 'function resolveSandboxSkillRuntimeInputs(e){');
  const markers = countOccurrences(content, MARKER);
  const originalMatches = countOccurrences(normalized, bundle ? DECLARATION + NATIVE_EXPRESSION + ';' : ORIGINAL);
  const currentMatches = countOccurrences(normalized, current);
  if (
    owners === 1 &&
    markers === (bundle ? 0 : 1) &&
    currentMatches === 1 &&
    originalMatches === 0
  ) {
    return 'current';
  }
  if (owners === 1 && markers === 0 && originalMatches === 1 && currentMatches === 0 && !bundle) {
    return 'pristine';
  }
  throw new Error(
    filePath + ': MXC skill projection is ambiguous, partial or not the locked shape.',
  );
}

function getTargets(runtimeDir) {
  const source = path.join(runtimeDir, SOURCE);
  const bundle = path.join(runtimeDir, 'gateway-bundle.mjs');
  return fs.existsSync(bundle) ? [source, bundle] : [source];
}

function applyPatch(runtimeDir) {
  const inspected = getTargets(runtimeDir).map(filePath => {
    const content = readRuntimeTextFile(filePath);
    return { filePath, content, state: inspect(content, filePath) };
  });
  if (inspected.length > 1 && inspected[0].state !== 'current') {
    throw new Error('Mixed pristine and patched MXC external skill targets.');
  }
  return inspected
    .filter(
      ({ filePath, content, state }) =>
        state === 'pristine' &&
        writeIfChanged(filePath, content, content.replace(ORIGINAL, CURRENT)),
    )
    .map(({ filePath }) => path.relative(runtimeDir, filePath));
}

function verifyPatch(runtimeDir) {
  for (const filePath of getTargets(runtimeDir)) {
    if (inspect(readRuntimeTextFile(filePath), filePath) !== 'current') {
      throw new Error(filePath + ': MXC external skill path patch is missing.');
    }
  }
}

module.exports = {
  applyPatch,
  verifyPatch,
  __testing: { CURRENT, MARKER, ORIGINAL, OWNER, SOURCE },
};
