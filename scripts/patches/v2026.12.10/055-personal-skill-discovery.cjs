'use strict';

// Capability: discover home-directory skills at native personal precedence.
// Target: OpenClaw 2026.12.10 limits the personal tier to its default state directory.
// Scope: the shared skill source plan for local discovery and its worker.
// Safety: enable only for the managed launch with a resolved user home, preserving workspace-only discovery.
// Remove when: native OpenClaw can opt into this same personal tier with a separate state directory.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  countOccurrences,
  findFilesContaining,
  readRuntimeTextFile,
  replaceUnique,
  writeIfChanged,
} = require('./_patch-utils.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');

const TARGET = 'dist/workspace-skill-sources-DAMH3gaY.mjs';
const OWNER = 'resolveWorkspaceSkillSourcePlan';
const CONTRACT = 'RUNTIME_PERSONAL_SKILL_DISCOVERY_V2026_12_10';
const PRISTINE_SHA256 = '96162ac2c9094325f411a9ab76f062621a992ea7985926047063bf242aa999d6';
const ORIGINAL = 'if(isDefaultStateDir())u.push({dir:path.resolve(r??`.`,`.agents`,`skills`),';
const CURRENT = ORIGINAL.replace(
  'isDefaultStateDir()',
  `/*${CONTRACT}*/isDefaultStateDir()||(r&&process.env.OPENCLAW_INCLUDE_PERSONAL_SKILLS==="1")`,
);

function transform(source) {
  assertCurrentPatchContract(source, CONTRACT, TARGET, false);
  const patched = source.includes(CURRENT);
  if (countOccurrences(source, CONTRACT) !== Number(patched)) {
    throw new Error(`${TARGET}: partial personal skill discovery patch`);
  }
  const pristine = patched ? replaceUnique(source, CURRENT, ORIGINAL, TARGET) : source;
  if (createHash('sha256').update(pristine).digest('hex') !== PRISTINE_SHA256) {
    throw new Error(`${TARGET}: personal skill source plan changed; rebuild from the locked package`);
  }
  return patched ? source : replaceUnique(source, ORIGINAL, CURRENT, TARGET);
}

function processTargets(root, verify) {
  const bundle = 'gateway-bundle.mjs';
  const bundled = fs.existsSync(path.join(root, bundle));
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...(bundled ? [bundle] : [])], 'personal skill discovery');
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  const next = transform(source);
  if ((verify || bundled) && next !== source) {
    throw new Error('Missing personal skill discovery patch');
  }
  if (bundled) {
    const content = readRuntimeTextFile(path.join(root, bundle));
    verifyBundledOwner(source, content, OWNER, [['path', /^path\d+$/u]]);
  }
  return !verify && writeIfChanged(file, source, next) ? [TARGET] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
