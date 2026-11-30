'use strict';

// Capability: refresh Gateway discovery immediately after a manual skill import.
// Target: OpenClaw 2026.10.7 skills.status only reads the existing discovery cache.
// Scope: explicit agent-level status refresh; ordinary status reads keep their native path.
// Safety: require a current administrator and reuse native workspace invalidation.
// Remove when: upstream skills.status({ refresh: true }) returns refreshed discovery.

const fs = require('node:fs');
const path = require('node:path');
const { countOccurrences, readRuntimeTextFile, replaceUnique, writeIfChanged } = require('./_patch-utils.js');

const SCHEMA = 'dist/agents-models-skills-Bqpau12X.mjs';
const HANDLER = 'dist/skills-Y9xSqBdN.mjs';
const BUNDLE = 'gateway-bundle.mjs';
const refreshImport = 'import { t as bumpSkillsSnapshotVersion } from "./refresh-state-CJGdcI_j.mjs";\n';
const watcherImport = 'import { r as ensureSkillsWatcher } from "./refresh-BKbsZtV1.mjs";\n';

function schemaEdit(source, bundle) {
  const indent = bundle ? '      ' : '\t';
  const type = bundle ? 'typebox_exports' : 'Type';
  const nativeFields =
    `SkillsStatusParamsSchema = closedObject({\n${indent}agentId: ${type}.Optional(NonEmptyString),\n` +
    `${indent}sessionKey: ${type}.Optional(NonEmptyString)`;
  const close = `\n${bundle ? '    ' : ''}});`;
  const original = nativeFields + close;
  const patched = nativeFields + `,\n${indent}refresh: ${type}.Optional(${type}.Boolean())` + close;
  if (countOccurrences(source, original) + countOccurrences(source, patched) !== 1)
    throw new Error('Unexpected skill status schema; rebuild the pristine runtime');
  return { original, patched, isPatched: source.includes(patched) };
}

function handlerEdit(source, bundle) {
  const declarations = [...source.matchAll(
    /^([\t ]*)(?:const )?handleSkillsStatus = async \(\{ params, respond(?:: (respond\d+))?, context(?:: context\d+)?, client(?:: (client\d+))?, signal, hasCurrentClientAuthority \}\) => \{$/gm,
  )];
  if (declarations.length !== 1) throw new Error('Expected one native skill status handler');
  const [header, baseIndent, respond = 'respond', client = 'client'] = declarations[0];
  const indentUnit = bundle ? '  ' : '\t';
  const indent = baseIndent + indentUnit;
  const start = declarations[0].index + header.length;
  const anchor = `\n${indent}await withSessionDiscoveryAccess({`;
  const offset = source.indexOf(anchor, start);
  if (offset < 0 || source.slice(start, offset).includes(`\n${baseIndent}};`))
    throw new Error('Native skill status discovery boundary changed');

  const refreshDenied = [
    'params.sessionKey !== void 0',
    `!${client}?.connect?.scopes?.includes("operator.admin")`,
    `${client}.invalidated`,
    `${client}.connectionSignal?.aborted`,
    'signal?.aborted',
    '!hasCurrentClientAuthority?.()',
  ].join(' || ');
  const deniedMessage = 'Skill discovery refresh requires an active administrator and an agent-level request.';
  const branch = [
    'if (params.refresh === true) {',
    `${indentUnit}if (${refreshDenied}) {`,
    `${indentUnit}${indentUnit}${respond}(false, void 0, errorShape(ErrorCodes.INVALID_REQUEST, "${deniedMessage}"));`,
    `${indentUnit}${indentUnit}return;`,
    `${indentUnit}}`,
    `${indentUnit}bumpSkillsSnapshotVersion({ workspaceDir: resolved.workspaceDir, reason: "manual" });`,
    '}',
  ].map(line => `\n${indent}${line}`).join('');
  const prefix = source.slice(start, offset);
  const patched = prefix.endsWith(branch);
  const original = patched ? prefix.slice(0, -branch.length) : prefix;
  if (original.includes('params.refresh') || original.includes('bumpSkillsSnapshotVersion'))
    throw new Error('Unexpected skill status refresh shape; rebuild the pristine runtime');
  return { patched, offset, branch };
}

function processTargets(root, verify) {
  const schemaFile = path.join(root, SCHEMA);
  const handlerFile = path.join(root, HANDLER);
  const schema = readRuntimeTextFile(schemaFile);
  const handler = readRuntimeTextFile(handlerFile);
  const fields = schemaEdit(schema, false);
  const owner = handlerEdit(handler, false);
  const refreshImports = countOccurrences(handler, refreshImport);
  const watcherImports = countOccurrences(handler, watcherImport);
  const hasImport = refreshImports === 1 && watcherImports === 1 &&
    handler.includes(refreshImport + watcherImport);
  const bundleFile = path.join(root, BUNDLE);
  if (owner.patched && hasImport && fields.isPatched) {
    if (fs.existsSync(bundleFile)) {
      const bundle = readRuntimeTextFile(bundleFile);
      if (
        !schemaEdit(bundle, true).isPatched ||
        !handlerEdit(bundle, true).patched ||
        countOccurrences(bundle, 'function bumpSkillsSnapshotVersion(params) {') !== 1
      )
        throw new Error('Native skill status refresh missing from the Gateway bundle');
    }
    return [];
  }
  if (owner.patched || refreshImports || fields.isPatched || fs.existsSync(bundleFile))
    throw new Error('Partial native skill status refresh; rebuild the pristine runtime');
  if (verify) throw new Error('Native skill status refresh is missing');

  const nextSchema = replaceUnique(schema, fields.original, fields.patched, SCHEMA);
  const nextHandler = replaceUnique(
    handler.slice(0, owner.offset) + owner.branch + handler.slice(owner.offset),
    watcherImport,
    refreshImport + watcherImport,
    HANDLER,
  );
  writeIfChanged(schemaFile, schema, nextSchema);
  writeIfChanged(handlerFile, handler, nextHandler);
  return [SCHEMA, HANDLER];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
