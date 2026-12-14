'use strict';

// Capability: admit host-only harnesses that enforce exact workspace file and tool policies.
// Target: OpenClaw 2026.12.10 shares the execution guard between harness preparation and invocation.
// Scope: workspaceOnly policy and its published harness capability.
// Safety: keep required workspace, sandbox, placement and permission checks.
// Remove when: native execution admits an equivalent exact host workspace file policy.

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
const { assertTargetPaths, functionRange } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const OWNER = 'resolveAgentHarnessExecutionRestriction';
const TARGET = 'dist/execution-environment-CII3XTLF.mjs';
const TYPES = 'dist/channel-core-DSQe0ViM.d.ts';
const CONTRACT = 'RUNTIME_HARNESS_WORKSPACE_FILE_ACCESS_V2026_12_10';
const CAPABILITY = 'workspaceOnlyFileAccessSupport';
const ORIGINAL = '[!r&&t.workspaceOnly,`workspace-only`,` cannot enforce this chat\'s workspace-only file access.';
const CURRENT = ORIGINAL.replace(
  '!r&&t.workspaceOnly',
  `!r&&t.workspaceOnly&&(e.${CAPABILITY}!==` + '`exact`' +
    '||e.conversationToolPolicySupport!==`exact`)/*' + CONTRACT + '*/',
);
const TYPE_ANCHOR = '  conversationToolPolicySupport?: "exact";\n';
const TYPE_CURRENT = TYPE_ANCHOR +
  '  /** Certifies configured workspace file access through the exact host tool policy. */\n' +
  `  ${CAPABILITY}?: "exact";\n`;

function editGuard(source) {
  assertCurrentPatchContract(source, CONTRACT, TARGET, false);
  const owner = functionRange(source, OWNER);
  const found = countOccurrences(source, CONTRACT);
  if (found === 1 && owner.text.includes(CURRENT) && countOccurrences(owner.text, CAPABILITY) === 1) {
    return source;
  }
  if (found !== 0 || owner.text.includes(CAPABILITY) ||
      !owner.text.includes('const r=t.nativeRuntimeConsent===e.id;') ||
      !owner.text.includes('[t.workspaceRequired,`workspace-only`,')) {
    throw new Error('Partial or changed native harness workspace file policy');
  }
  const edited = replaceUnique(owner.text, ORIGINAL, CURRENT, TARGET);
  return source.slice(0, owner.start) + edited + source.slice(owner.end);
}

function editTypes(source) {
  const found = countOccurrences(source, CAPABILITY);
  if (found === 1 && source.includes(TYPE_CURRENT)) return source;
  if (found !== 0) throw new Error('Partial native harness SDK workspace file capability');
  return replaceUnique(source, TYPE_ANCHOR, TYPE_CURRENT, TYPES);
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...(bundled ? ['gateway-bundle.mjs'] : [])], OWNER);
  const planned = [[TARGET, editGuard], [TYPES, editTypes]].map(([name, edit]) => {
    const file = path.join(root, name);
    const before = readRuntimeTextFile(file);
    return { name, file, before, after: edit(before) };
  });
  const edits = planned.filter(({ before, after }) => before !== after);
  if (edits.length && (verify || bundled || edits.length !== planned.length)) {
    throw new Error('Incomplete native harness workspace file access patch');
  }
  if (bundled) verifyBundledOwner(planned[0].before, readRuntimeTextFile(bundle), OWNER);
  return edits.filter(({ file, before, after }) => writeIfChanged(file, before, after))
    .map(({ name }) => name);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
