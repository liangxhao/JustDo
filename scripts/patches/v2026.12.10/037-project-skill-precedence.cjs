'use strict';

// Capability: prefer the current execution directory's skills over same-named assistant skills.
// Target: pristine openclaw@2026.12.10 merges the execution directory as the lower tier.
// Scope: native skill tier merging and discovery fingerprints in the published runtime.
// Safety: retain native source identity, snapshot selection, eligibility and Library pins.
// Remove when: OpenClaw supports execution-directory-first discovery with separate assistant homes.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  countOccurrences,
  findFilesContaining,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths, functionRange } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const CONTRACT = 'RUNTIME_PROJECT_SKILL_PRECEDENCE_V2026_12_10';
const TARGET = 'dist/workspace-skill-loader-BjMcSvW-.mjs';
const OWNER = 'mergeSkillTiers';
const DISCOVERY_TARGET = 'dist/skills/runtime/discovery.worker.js';
const DISCOVERY_CONTRACT = 'RUNTIME_PROJECT_SKILL_DISCOVERY_PRECEDENCE_V2026_12_10';
const DISCOVERY_FINGERPRINT = 'fingerprint:sha256Hex(JSON.stringify([f,d.runtime]))';
const DISCOVERY_PRISTINE_SHA256 = '12f5542ee7de8a02ed761760c41843d921c15ece4088e9f8767c23ce745d4a08';
const MERGE_PRISTINE_SHA256 = '253fa47331ec6e150ea278c067b4397a277e9827bdc556c139465050d4d561ef';
const ASSISTANT = 'mergeSkillRecords(mergeRemoteNodeSkillEntries(select(e.agent),t?.eligibility?.nodeSkills,t?.matchesSnapshotSkill),e.sourceKey,r)';
const PROJECT = 'mergeSkillRecords(select(e.execution),e.sourceKey,r)';
const ORIGINAL = `const i=${ASSISTANT};if(e.execution.length>0)appendLowerPrecedenceSkillRecords(i,${PROJECT},`;
// Reuse the sorted assistant tier when no eligible project skill exists.
function projectFirst(output, project, assistant, marker) {
  return `const projectSkills=${project};const assistantSkills=${assistant};` +
    `const ${output}=projectSkills?.length?projectSkills:assistantSkills;` +
    `/*${marker}*/if(${output}!==assistantSkills)appendLowerPrecedenceSkillRecords(${output},assistantSkills,`;
}
const CURRENT = projectFirst('i', `e.execution.length?${PROJECT}:undefined`, ASSISTANT, CONTRACT);

function transform(source, file = TARGET) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const range = functionRange(source, OWNER);
  const patched = range.text.includes(CURRENT);
  const pristine = patched ? range.text.replace(CURRENT, ORIGINAL) : range.text;
  if (countOccurrences(source, CONTRACT) !== Number(patched) || !pristine.includes(ORIGINAL) ||
      createHash('sha256').update(pristine).digest('hex') !== MERGE_PRISTINE_SHA256) {
    throw new Error(`${file}: historical, partial or changed skill precedence; rebuild pristine runtime`);
  }
  return patched ? source : source.slice(0, range.start) + pristine.replace(ORIGINAL, CURRENT) + source.slice(range.end);
}

function transformDiscovery(source, file = DISCOVERY_TARGET) {
  assertCurrentPatchContract(source, DISCOVERY_CONTRACT, file, false);
  const original = [
    'const f=mergeSkillRecords(d.entries,n,false);',
    'appendLowerPrecedenceSkillRecords(f,mergeSkillRecords(d.executionEntries,n,false),()=>{});',
  ].join('');
  const current = projectFirst(
    'f',
    'd.executionEntries.length?mergeSkillRecords(d.executionEntries,n,false):undefined',
    'mergeSkillRecords(d.entries,n,false)',
    DISCOVERY_CONTRACT,
  ) + '()=>{});';
  const patched = source.includes(current);
  const pristine = patched ? source.replace(current, original) : source;
  // Lock the separate worker's complete owner, including the fingerprint input
  // and watched roots that must remain identical to the published runtime.
  if (countOccurrences(source, DISCOVERY_CONTRACT) === Number(patched) && pristine.includes(original) &&
      createHash('sha256').update(pristine).digest('hex') === DISCOVERY_PRISTINE_SHA256) {
    return patched ? source : source.replace(original, current);
  }
  throw new Error(`${file}: historical, partial or changed skill discovery; rebuild pristine runtime`);
}

function processTargets(root, verify) {
  const bundle = fs.existsSync(path.join(root, 'gateway-bundle.mjs')) ? ['gateway-bundle.mjs'] : [];
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...bundle], 'project skill precedence');
  const discoveryFiles = findFilesContaining(root, DISCOVERY_FINGERPRINT);
  assertTargetPaths(root, discoveryFiles, [DISCOVERY_TARGET], 'project skill discovery fingerprint');
  const owners = [
    { file: path.join(root, TARGET), rewrite: transform },
    ...discoveryFiles.map(file => ({ file, rewrite: transformDiscovery })),
  ];
  const plans = owners.map(({ file, rewrite }) => {
    const source = readRuntimeTextFile(file);
    return { file, source, next: rewrite(source, file) };
  });
  if (plans.some(plan => plan.source === plan.next) && plans.some(plan => plan.source !== plan.next)) {
    throw new Error('Mixed source/bundle project skill precedence; rebuild pristine runtime');
  }
  if ((verify || bundle.length) && plans.some(plan => plan.source !== plan.next)) {
    throw new Error('Project skill precedence is missing');
  }
  if (bundle.length) {
    const file = path.join(root, bundle[0]);
    const content = readRuntimeTextFile(file);
    assertCurrentPatchContract(content, CONTRACT, file, false);
    verifyBundledOwner(plans[0].source, content, OWNER, [
      ['appendLowerPrecedenceSkillRecords', /^appendLowerPrecedenceSkillRecords\d+$/u],
      ['mergeSkillRecords', /^mergeSkillRecords\d+$/u],
    ]);
  }
  return verify ? [] : plans.filter(plan => writeIfChanged(plan.file, plan.source, plan.next))
    .map(plan => path.relative(root, plan.file));
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, transformDiscovery, TARGET, CONTRACT, DISCOVERY_TARGET, DISCOVERY_CONTRACT },
};
