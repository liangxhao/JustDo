'use strict';

// Capability: apply configured replacements to the final model-aware system prompt.
// Target: openclaw@2026.12.10 embedded attempt system prompt assembly.
// Scope: one native installation point, with replacement policy owned by the application.
// Safety: replacements only affect the assembled system prompt.
// Remove when: OpenClaw exposes an equivalent final system prompt transform.
const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, nativeSupportImport, nativeSupportModule, readRuntimeTextFile,
  replaceUnique, writeIfChanged } = require('./_patch-utils.js');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');
const { functionRange, prepend } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_FINAL_SYSTEM_PROMPT_REPLACEMENTS_V2026_12_10';
const TARGET = 'dist/attempt-system-prompt-prepare-CbVAHRZL.mjs';
const OWNER = 'prepareEmbeddedAttemptPromptAssembly';
const SUPPORT = 'final-system-prompt.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const IMPORT = `import { applyFinalSystemPromptReplacements } from "${nativeSupportImport(TARGET, SUPPORT)}";`;
const FINAL_ANCHOR = 'if(N!==c)setSystemPrompt(N);const P=e.orphanRepair?.messageEntry;';
const FINAL_REPLACEMENT = [
  '\tconst finalSystemPrompt = applyFinalSystemPromptReplacements(N);',
  '\tif (finalSystemPrompt !== c) setSystemPrompt(finalSystemPrompt);',
  '\tconst P = e.orphanRepair?.messageEntry;',
].join('\n');

function verifyPromptPatch(source, file, bundle = false) {
  assertCurrentPatchContract(source, CONTRACT, file, !bundle);
  const { text } = functionRange(source, OWNER);
  const seam = /const ([\w$]+)\s*=\s*[\w$]+\s*\?\s*([\w$]+)\s*:\s*appendModelIdentitySystemPrompt\d*\(\{[^;]*\}\);\s*const finalSystemPrompt\s*=\s*applyFinalSystemPromptReplacements\(\1\);\s*if\s*\(finalSystemPrompt\s*!==\s*\2\)\s*setSystemPrompt\d*\(finalSystemPrompt\);\s*const [\w$]+\s*=\s*[\w$]+\.orphanRepair\?\.messageEntry;/gu;
  if ([...text.matchAll(seam)].length !== 1 || text.split('applyFinalSystemPromptReplacements(').length !== 2 ||
      (!bundle && (!source.includes(IMPORT) || !text.includes(FINAL_REPLACEMENT))))
    throw new Error(`${file}: final system prompt policy binding changed`);
}

function transform(source, file = TARGET) {
  if (source.includes(CONTRACT)) {
    verifyPromptPatch(source, file);
    return source;
  }
  assertCurrentPatchContract(source, CONTRACT, file, false);
  if (source.includes('applyFinalSystemPromptReplacements')) throw new Error(`${file}: incomplete prompt policy`);
  const owner = functionRange(source, OWNER);
  const body = replaceUnique(owner.text, FINAL_ANCHOR, FINAL_REPLACEMENT, file);
  const patched = prepend(source.slice(0, owner.start) + body + source.slice(owner.end), `// ${CONTRACT}\n${IMPORT}\n`);
  verifyPromptPatch(patched, file);
  return patched;
}

function processTargets(root, verify) {
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const support = path.join(root, 'dist', 'native-support', SUPPORT);
  const current = source.includes(CONTRACT);
  if (current !== fs.existsSync(support) || (!current && (verify || fs.existsSync(bundle))))
    throw new Error('Final system prompt replacement is incomplete; rebuild the pristine runtime.');
  if (current) {
    verifyPromptPatch(source, file);
    nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, true);
    if (fs.existsSync(bundle)) {
      const bundled = readRuntimeTextFile(bundle);
      verifyPromptPatch(bundled, bundle, true);
      verifyNativeSupportBindings(bundled, fs.readFileSync(SUPPORT_SOURCE, 'utf8'), undefined, {
        module: SUPPORT, owner: path.basename(TARGET),
      });
    }
    return [];
  }
  const patched = transform(source, file);
  writeIfChanged(file, source, patched);
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE);
  return [TARGET, 'dist/native-support/' + SUPPORT];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
