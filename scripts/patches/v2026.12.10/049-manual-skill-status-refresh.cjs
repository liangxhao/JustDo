'use strict';

// Capability: refresh skill discovery after an authorized manual import.
// Target: OpenClaw 2026.12.10 implements refresh under the ordinary skills.status read scope.
// Scope: explicit refresh on the existing agent-level status method.
// Safety: preserve ordinary reads and require current administrator authority for discovery mutation.
// Remove when: native explicit refresh checks equivalent authority and rejects session-scoped requests.

const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  findFilesContaining,
  findMatchingDelimiter,
  readRuntimeTextFile,
  replaceUnique,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const TARGET = 'dist/skills-DJ6thbs3.mjs';
const CONTRACT = 'RUNTIME_SKILL_STATUS_REFRESH_AUTHORITY_V2026_12_10';
const START = 'async({params:e,respond:t,context:n,client:r,signal:i})=>{';
const REFRESH = 'if(e.refresh===true)await refreshSkillsDiscovery({config:o.cfg});';
const DENIED = 'Skill discovery refresh requires an active administrator and an agent-level request.';
const WITH_AUTHORITY = START.replace('signal:i', 'signal:i,hasCurrentClientAuthority') + `
  /*${CONTRACT}*/
  const mayRefreshSkills = () => e.sessionKey === void 0 &&
    r?.connect?.scopes?.includes("operator.admin") && !r.invalidated &&
    !r.connectionSignal?.aborted && !i?.aborted && hasCurrentClientAuthority?.();
  if (e.refresh === true && !mayRefreshSkills()) {
    t(false, void 0, errorShape(ErrorCodes.INVALID_REQUEST, "${DENIED}"));
    return;
  }
`;
const CURRENT_REFRESH = `if (e.refresh === true) {
  if (!mayRefreshSkills()) throw new Error("${DENIED}");
  await refreshSkillsDiscovery({config:o.cfg});
}`;

function handlerRange(source) {
  const matches = [...source.matchAll(/\bhandleSkillsStatus\s*=\s*defineValidatedGatewayHandler\d*\(/gu)];
  if (matches.length !== 1) throw new Error('Native skill status handler owner changed');
  const begin = matches[0].index + matches[0][0].indexOf('defineValidatedGatewayHandler');
  const open = matches[0].index + matches[0][0].length - 1;
  const end = findMatchingDelimiter(source, open, '(', ')', 'skills.status') + 1;
  return { begin, end, code: source.slice(begin, end) };
}

function editHandler(source) {
  assertCurrentPatchContract(source, CONTRACT, TARGET, false);
  const { begin, end, code } = handlerRange(source);
  if (code.includes(WITH_AUTHORITY) && code.includes(CURRENT_REFRESH) && !code.includes(REFRESH)) {
    return source;
  }
  if (source.includes(CONTRACT) || code.includes('mayRefreshSkills')) {
    throw new Error('Partial skills.status refresh authority patch');
  }
  const guarded = replaceUnique(code, START, WITH_AUTHORITY, TARGET);
  return source.slice(0, begin) + replaceUnique(guarded, REFRESH, CURRENT_REFRESH, TARGET) +
    source.slice(end);
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  const files = findFilesContaining(root, ['handleSkillsStatus', 'refreshSkillsDiscovery']);
  assertTargetPaths(root, files, [TARGET, ...(bundled ? ['gateway-bundle.mjs'] : [])], 'skill status refresh');
  const file = path.join(root, TARGET);
  const before = readRuntimeTextFile(file);
  const next = editHandler(before);
  if ((verify || bundled) && next !== before) throw new Error('Missing skills.status refresh authority');
  if (bundled) {
    const wrap = source => `function skillStatusHandler(){ return ${handlerRange(source).code}; }`;
    const aliases = [
      'defineValidatedGatewayHandler', 'withSessionDiscoveryAccess', 'errorShape',
      'parseAgentSessionKey', 'tryResolveAmbientOwnerAgentId', 'refreshSkillsDiscovery',
      'ensureSkillsWatcher', 'ErrorCodes', 'resolveSkillsAgentWorkspace',
    ].map(name => [name, new RegExp(`^${name}\\d+$`, 'u')]);
    verifyBundledOwner(wrap(before), wrap(readRuntimeTextFile(bundle)), 'skillStatusHandler', aliases);
  }
  return !verify && writeIfChanged(file, before, next) ? [TARGET] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
