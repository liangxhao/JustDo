'use strict';

// Capability: keep external Windows directory junctions during recovery capture.
// Target: openclaw@2026.12.6 recreates accepted external junctions as privileged symlinks.
// Scope: the native recovery-copy filter in core and the preparation worker.
// Safety: the native filter handles references and relocated links first.
// Remove when: every native recovery copy owner preserves admitted Windows junctions.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { assertCurrentPatchContract, findFilesContaining, findMatchingDelimiter,
  isGatewayBundlePath, readRuntimeTextFile, writeIfChanged } = require('./_patch-utils.js');
const { assertTargetPaths, collect, one, parse, prepend } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'PLUGIN_RECOVERY_JUNCTIONS_V2026_12_6';
const OWNERS = {
  'dist/native-resource-private/plugin-recovery-source-copy-C9bv2G8h.mjs':
    '92a319d8a616cdbf9165ee8d3725ed612a57a6332384d0e236891b18cf6f15fb',
  'dist/plugin-generation-source-lookup-B-Yy44eI.mjs':
    '92a319d8a616cdbf9165ee8d3725ed612a57a6332384d0e236891b18cf6f15fb',
  'dist/plugins/plugin-generation-preparation.worker.js':
    'b1623652854c2048040a349257d5c14e7c5f4421dcad5318f4e7219abd4d401d',
};

function withExternalRecoveryJunction(nativeFilter) {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  return (from, to) => {
    const accepted = nativeFilter(from, to);
    if (!accepted || process.platform !== 'win32') return accepted;
    if (!fs.lstatSync(from).isSymbolicLink()) return true;
    const target = fs.readlinkSync(from);
    if (!path.isAbsolute(target)) return true;
    let directory;
    try {
      directory = fs.statSync(from).isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return true;
      throw error;
    }
    if (!directory) return true;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(target, to, 'junction');
    return false;
  };
}

function range(source, pattern, file) {
  const match = one([...source.matchAll(pattern)], file);
  const open = source.indexOf('{', source.indexOf(')', match.index));
  const end = findMatchingDelimiter(source, open, '{', '}', file) + 1;
  return { start: match.index, end, text: source.slice(match.index, end) };
}

function transform(source, file) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const owner = range(source, /\bfunction\*\s*copyPluginRecoveryFiles\(/gu, file);
  const ast = parse(owner.text);
  if (ast.parseDiagnostics.length) throw new Error(`${file}: invalid native recovery owner`);
  const copy = one(collect(ast, ts.isYieldExpression), file).expression;
  const options = copy?.elements?.[2];
  const filter = one(options?.properties?.filter(node => node.name?.getText(ast) === 'filter') ?? [], file).initializer;
  const current = ts.isCallExpression(filter) && filter.expression.getText(ast) === 'withExternalRecoveryJunction';
  const native = current ? one([...filter.arguments], file) : filter;
  if (!ts.isArrowFunction(native) ||
      !native.getText(ast).includes('linkPluginNativeReference(') ||
      !owner.text.includes('createPluginNativeReferenceValidator(')) {
    throw new Error(`${file}: native recovery reference custody changed`);
  }
  const bundle = isGatewayBundlePath(file);
  const pristine = owner.text.slice(0, filter.getStart(ast)) + native.getText(ast) + owner.text.slice(filter.end);
  if (!bundle && createHash('sha256').update(pristine).digest('hex') !== OWNERS[file]) {
    throw new Error(`${file}: unexpected pristine recovery owner`);
  }
  if (current) {
    assertCurrentPatchContract(source, CONTRACT, file, !bundle);
    const helper = range(source, /\bfunction withExternalRecoveryJunction\(/gu, file);
    if (canonicalHelper(helper.text) !== canonicalHelper(withExternalRecoveryJunction.toString()))
      throw new Error(`${file}: external recovery junction helper changed`);
    return source;
  }
  if (source.includes(CONTRACT) || source.includes('function withExternalRecoveryJunction(') || bundle)
    throw new Error(`${file}: incomplete Windows recovery junction patch`);
  const patched = owner.text.slice(0, filter.getStart(ast)) +
    `withExternalRecoveryJunction(${native.getText(ast)})` + owner.text.slice(filter.end);
  return prepend(source.slice(0, owner.start) + patched + source.slice(owner.end),
    `// ${CONTRACT}\n${withExternalRecoveryJunction.toString()}\n`);
}

function processTargets(root, verify) {
  const bundle = fs.existsSync(path.join(root, 'gateway-bundle.mjs'));
  const files = findFilesContaining(root, 'copyPluginRecoveryFiles(')
    .filter(file => /\bfunction\*\s*copyPluginRecoveryFiles\(/u.test(readRuntimeTextFile(file)));
  assertTargetPaths(root, files, [...Object.keys(OWNERS), ...(bundle ? ['gateway-bundle.mjs'] : [])],
    'plugin recovery junctions');
  const plans = files.map(file => {
    const before = readRuntimeTextFile(file);
    const relative = path.relative(root, file).replaceAll(path.sep, '/');
    return { file, relative, before, after: transform(before, relative) };
  });
  const pending = plans.filter(({ before, after }) => before !== after);
  if (!pending.length) return [];
  if (verify || pending.length !== plans.length) throw new Error('Incomplete plugin recovery junctions');
  return pending.filter(({ file, before, after }) => writeIfChanged(file, before, after))
    .map(({ relative }) => relative);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
