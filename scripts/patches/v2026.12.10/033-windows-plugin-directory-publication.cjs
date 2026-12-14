'use strict';

// Capability: preserve plugin directory publication, retained hardlink backup and rollback.
// Target: pristine openclaw@2026.12.10 and @openclaw/fs-safe@0.28.2 copied-directory publication.
// Scope: plugin-only backup/restore hardlinks and bounded Windows staged-publication recovery.
// Safety: unchanged source policy, identity and owner checks; bounded local NTFS publication recovery.
// Remove when: native installs provide retained-hardlink backup/rollback and bounded Windows recovery.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { parseExpressionAt, tokenizer } = require('acorn');
const {
  canonicalHelper,
  verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');
const {
  findMatchingDelimiter,
  nativeSupportModule,
  writeIfChanged,
} = require('./_patch-utils.js');

const CONTRACT = 'RUNTIME_WINDOWS_PLUGIN_PUBLICATION_V2026_12_10';
const SUPPORT = 'plugin-directory-publication.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const HELPER = 'createPluginDirectoryPublicationRecovery';
const TARGETS = {
  move: 'node_modules/@openclaw/fs-safe/dist/move-path.js',
  guard: 'node_modules/@openclaw/fs-safe/dist/guarded-mutation.js',
  install: 'dist/install-package-dir-CrIdmYVj.mjs',
  filesystem: 'dist/package-update-filesystem-CGWwL5Rk.mjs',
  plugin: 'dist/npm-managed-root-C6EE1S_Q.mjs',
};
const FS_SAFE_DIST = 'node_modules/@openclaw/fs-safe/dist/';
const NATIVE_BINDINGS = {
  sameIdentity: 'function sameIdentity(a, b) { return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs; }',
  modeBits: 'function modeBits(mode) { return Number(mode & 511n); }',
};
const CHANGES = {
  move: [
    ['import { randomUUID } from "node:crypto";', `import { randomUUID } from "node:crypto";\nimport { execFile } from "node:child_process";\nimport { ${HELPER} } from "../../../../dist/native-support/${SUPPORT}";`],
    ['options.onCreated?.(fsSync.lstatSync(to, { bigint: true }));', 'const created = fsSync.lstatSync(to, { bigint: true });\n        options.onCreated?.(created);\n        options.recordCreated?.(to, created);', 2],
    ['aliases: options.aliases,', 'aliases: options.aliases, recordCreated: options.recordCreated,'],
    ['onCreated: options.onCreated,', 'onCreated: created => { options.onCreated?.(created); options.recordCreated?.(to, created); },'],
    ['const stage = await createMoveStageOwner(staged);', 'const stage = await createMoveStageOwner(staged);\n    const copied = options.windowsPluginPublicationRecovery === true && process.platform === "win32" ? new Map() : undefined;'],
    ['onCreated: stage.record,', 'onCreated: stage.record,\n            recordCreated: copied ? (file, identity) => copied.set(file, { dev: identity.dev, ino: identity.ino }) : undefined,'],
    ['assertBeforeRename: () => { assertBeforeRename(); stage.assertCurrent(); },', `assertBeforeRename: () => { assertBeforeRename(); stage.assertCurrent(); },
            recoverRename: copied ? ${HELPER}({ sourcePath, staged, targetPath, manifest, copied,
                assertCurrent: () => { assertSourceParent?.(); assertBeforeRename(); stage.assertCurrent(); }
            }, { fs: fsSync, path, execFile, platform: process.platform, env: process.env }) : undefined,`],
  ],
  guard: [[
    'await fs.rename(params.from, params.to);',
    `try { await fs.rename(params.from, params.to); }
        catch (error) {
            if (!params.recoverRename) throw error;
            await params.recoverRename(error, () => {
                assertSyncDirectoryGuard(sourceGuard);
                assertSyncDirectoryGuard(targetGuard);
                params.assertBeforeRename?.();
                return fs.rename(params.from, params.to);
            });
        }`,
  ]],
  install: [[
    'onPublished:e=>{g.restore=e},sourceHardlinks:_,',
    'onPublished:e=>{g.restore=e},sourceHardlinks:capturedInstallParameters.allowInstalledTreeHardlinks===true?"allow":_,',
  ], [
    'onPublished:e=>{g.backup=e},sourceHardlinks:_,',
    'onPublished:e=>{g.backup=e},sourceHardlinks:e.allowInstalledTreeHardlinks===true?"allow":_,',
  ], [
    'onPublished:e=>{g.install=e},sourceHardlinks:_,',
    'onPublished:e=>{g.install=e},windowsPluginPublicationRecovery:e.windowsPluginPublicationRecovery===true,sourceHardlinks:_,',
  ], [
    'const _=e.sourceHardlinks===`package-manager`?`allow`:`reject`;',
    'const capturedInstallParameters=e;const _=e.sourceHardlinks===`package-manager`?`allow`:`reject`;',
  ]],
  filesystem: [[
    'movePathWithCopyFallback({from:e,sourceHardlinks:i,to:t,',
    'movePathWithCopyFallback({from:e,sourceHardlinks:i,windowsPluginPublicationRecovery:n.windowsPluginPublicationRecovery===true,to:t,',
  ]],
  plugin: [[
    'omitOpenClawHostDependency:true,sourceHardlinks:e.sourceHardlinks??`reject`,',
    'omitOpenClawHostDependency:true,windowsPluginPublicationRecovery:true,allowInstalledTreeHardlinks:true,sourceHardlinks:e.sourceHardlinks??`reject`,',
  ]],
};

function occurrences(source, text) { return source.split(text).length - 1; }
function transform(source, kind, file = TARGETS[kind]) {
  if (source.includes('RUNTIME_WINDOWS_PLUGIN_PUBLICATION_V2026_11_7'))
    throw new Error(`${file}: historical Windows plugin publication patch; rebuild pristine runtime`);
  let next = source;
  let current = 0;
  let pristine = 0;
  for (const [before, after, count = 1] of CHANGES[kind]) {
    const replaced = occurrences(next, after);
    if (replaced === count && occurrences(next.split(after).join(''), before) === 0) current++;
    else if (replaced === 0 && occurrences(next, before) === count) {
      next = next.split(before).join(after);
      pristine++;
    } else throw new Error(`${file}: historical or partial Windows plugin publication shape`);
  }
  if (current && pristine) throw new Error(`${file}: mixed Windows plugin publication shape`);
  if (current) {
    if (occurrences(source, CONTRACT) !== 1) throw new Error(`${file}: publication marker missing or duplicated`);
    return source;
  }
  if (source.includes(CONTRACT)) throw new Error(`${file}: partial Windows plugin publication marker`);
  return `// ${CONTRACT}\n${next}`;
}

function functionBody(source, name) {
  const matches = [...source.matchAll(new RegExp(`\\bfunction ${name}\\(`, 'g'))];
  if (matches.length !== 1) throw new Error(`Bundled publication owner ${name} changed`);
  const start = matches[0].index;
  const parameters = source.indexOf('(', start);
  const close = findMatchingDelimiter(source, parameters, '(', ')', name);
  const open = source.indexOf('{', close);
  const end = findMatchingDelimiter(source, open, '{', '}', name) + 1;
  return source.slice(source.slice(start - 6, start) === 'async ' ? start - 6 : start, end);
}

function moduleAliases(source) {
  const names = new Map();
  const nativeImport = /(import\s*(?:[\w$]+\s*,?\s*)?(?:\{[^{};]*\}|\*\s+as\s+[\w$]+)?\s*from\s*["'](node:[^"']+|@openclaw\/fs-safe\/(?:advanced|errors|path))["'])/y;
  // The full bundle also embeds scripts containing import-shaped strings.
  for (const token of tokenizer(source, { ecmaVersion: 'latest', sourceType: 'module' })) {
    if (token.type.label !== 'import') continue;
    nativeImport.lastIndex = token.start;
    const match = nativeImport.exec(source);
    if (!match) continue;
    const ast = ts.createSourceFile('import.js', match[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = ast.statements[0];
    const clause = declaration.importClause;
    if (clause?.name) names.set(clause.name.text, '__native_' + match[2].replace(/\W/g, '_'));
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        names.set(element.name.text, '__native_' + match[2].replace(/\W/g, '_') + '_' + (element.propertyName ?? element.name).text);
  }
  // These retained native helpers are renamed by the complete Gateway graph.
  // Their complete definitions are independently verified below, never accepted by name alone.
  for (const name of Object.keys(NATIVE_BINDINGS))
    for (const match of source.matchAll(new RegExp(`\\b(${name}(?:\\$\\d+|\\d+)?)(?=\\s*\\()`, 'g')))
      names.set(match[1], '__native_fs_safe_' + name);
  if (source.includes('import { realpathSync } from "./realpath.js";'))
    names.set('realpathSync', '__native_fs_safe_realpathSync');
  return names;
}

function normalizedOwner(source, name, aliases) {
  const ast = ts.createSourceFile('owner.js', functionBody(source, name), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const transformed = ts.transform(ast, [context => {
    const visit = node => {
      if (ts.isShorthandPropertyAssignment(node) && aliases.has(node.name.text))
        return ts.factory.createPropertyAssignment(node.name.text, ts.factory.createIdentifier(aliases.get(node.name.text)));
      if (ts.isIdentifier(node) && aliases.has(node.text) &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
          !(ts.isPropertyAssignment(node.parent) && node.parent.name === node))
        return ts.factory.createIdentifier(aliases.get(node.text));
      return ts.visitEachChild(node, visit, context);
    };
    return root => ts.visitNode(root, visit);
  }]);
  try { return canonicalHelper(ts.createPrinter({ removeComments: true }).printFile(transformed.transformed[0])); }
  finally { transformed.dispose(); }
}

function bundleModule(source, file) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headers = [...source.matchAll(new RegExp(`^// (?:[^\r\n]+/)?${escaped}\r?$`, 'gm'))];
  if (headers.length !== 1) throw new Error(`Bundled publication native module changed: ${file}`);
  const rest = source.slice(headers[0].index + headers[0][0].length);
  const next = rest.search(/^\/\/ [^\r\n]+\.[cm]?js\r?$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

function ownerReference(owner, name, classReference = false) {
  const reference = classReference ? `\\binstanceof\\s+(${name}(?:\\$\\d+|\\d+)?)\\b` :
    `\\b(${name}(?:\\$\\d+|\\d+)?)(?=\\s*\\()`;
  const names = [...new Set([...owner.matchAll(new RegExp(reference, 'g'))].map(match => match[1]))];
  if (names.length !== 1) throw new Error(`Bundled publication native reference changed: ${name}`);
  return names[0];
}

function verifyInlineFunction(actualModule, actualName, actualAliases, expectedModule, expectedName) {
  const normalName = '__publication_native_' + expectedName;
  const actual = new Map(actualAliases).set(actualName, normalName);
  const expected = moduleAliases(expectedModule).set(expectedName, normalName);
  if (normalizedOwner(actualModule, actualName, actual) !== normalizedOwner(expectedModule, expectedName, expected))
    throw new Error(`Bundled publication native binding changed: ${expectedName}`);
}

function verifyBundledInstaller(source, expected, aliases, root) {
  const name = 'installPackageDir';
  const expectedAliases = moduleAliases(expected);
  const facade = fs.readFileSync(path.join(root, 'dist/fs-safe-DbMlAPjw.mjs'), 'utf8');
  const errno = fs.readFileSync(path.join(root, 'dist/errno-DUBt6SQQ.mjs'), 'utf8');
  const safePath = fs.readFileSync(path.join(root, 'dist/install-safe-path-D2Cyplr6.mjs'), 'utf8');
  // The Gateway inlines the core facades, retaining the installed fs-safe
  // imports. Verify the re-exports before normalizing their native bindings.
  if (!expected.includes('import{t as hasErrnoCode}from"./errno-DUBt6SQQ.mjs";') ||
      !expected.includes('import{l as pathExists,t as FsSafeError}from"./fs-safe-DbMlAPjw.mjs";') ||
      !expected.includes('import{i as assertInstallBaseStable,n as INSTALL_TRANSACTION_DIR_PREFIX,o as resolveInstallPublishTarget,r as assertCanonicalPathWithinBase,t as INSTALL_BASE_CHANGED_ERROR_MESSAGE}from"./install-safe-path-D2Cyplr6.mjs";') ||
      !/\bexport\{[^}]*\bpathExists as l,[^}]*\bFsSafeError\$1 as t,/u.test(facade) ||
      !/\bexport\{[^}]*\bassertCanonicalPathWithinBase as r,/u.test(safePath) ||
      !/\bexport\{[^}]*\bhasErrnoCode as t\}/u.test(errno))
    throw new Error('Windows publication installer native imports changed');
  const facadeAliases = moduleAliases(facade);
  const fsSafeError = facadeAliases.get('FsSafeError$1');
  const hasErrnoCode = moduleAliases(errno).get('hasErrnoCode');
  const assertCanonicalPath = moduleAliases(safePath).get('assertCanonicalPathWithinBase');
  if (fsSafeError !== '__native__openclaw_fs_safe_errors_FsSafeError' ||
      hasErrnoCode !== '__native__openclaw_fs_safe_path_hasNodeErrorCode' ||
      assertCanonicalPath !== '__native__openclaw_fs_safe_advanced_assertCanonicalPathWithinBase')
    throw new Error('Windows publication installer native facade bindings changed');
  expectedAliases.set('FsSafeError', fsSafeError);
  expectedAliases.set('hasErrnoCode', hasErrnoCode);
  expectedAliases.set('assertCanonicalPathWithinBase', assertCanonicalPath);

  const installer = functionBody(source, name);
  const inline = (file, expectedName, binding) => {
    const actualName = ownerReference(installer, expectedName);
    const actualModule = bundleModule(source, FS_SAFE_DIST + file);
    const expectedModule = fs.readFileSync(path.join(root, FS_SAFE_DIST + file), 'utf8');
    if (expectedName === 'hasNodeErrorCode') {
      const isNodeError = ownerReference(functionBody(actualModule, actualName), 'isNodeError');
      verifyInlineFunction(actualModule, isNodeError, aliases, expectedModule, 'isNodeError');
    }
    verifyInlineFunction(actualModule, actualName, aliases, expectedModule, expectedName);
    aliases.set(actualName, binding);
  };
  for (const [file, expectedName, binding] of [
    ['directory-guard.js', 'readDirectoryIdentity', expectedAliases.get('readDirectoryIdentity')],
    ['directory-guard.js', 'assertDirectoryIdentitySync', expectedAliases.get('assertDirectoryIdentitySync')],
    ['path.js', 'hasNodeErrorCode', hasErrnoCode],
    ['install-path.js', 'assertCanonicalPathWithinBase', assertCanonicalPath],
  ]) inline(file, expectedName, binding);

  const errorClassName = ownerReference(installer, 'FsSafeError', true);
  const errorFile = FS_SAFE_DIST + 'errors.js';
  const actualErrors = bundleModule(source, errorFile);
  const expectedErrors = fs.readFileSync(path.join(root, errorFile), 'utf8');
  const actualClass = [...actualErrors.matchAll(new RegExp(`\\b${errorClassName.replace(/\$/g, '\\$')}\\s*=\\s*(?=class\\b)`, 'g'))];
  const expectedClass = [...expectedErrors.matchAll(/\bexport\s+(?=class\s+FsSafeError\b)/g)];
  if (actualClass.length !== 1 || expectedClass.length !== 1)
    throw new Error('Bundled publication native error class binding changed');
  const classBody = (text, match) => {
    const start = match.index + match[0].length;
    const declaration = parseExpressionAt(text, start, { ecmaVersion: 'latest' });
    if (declaration.type !== 'ClassExpression') throw new Error('Invalid native publication error class');
    let body = text.slice(start, declaration.end);
    // Preserve static field names during local constructor parameter renaming.
    for (const field of [...declaration.body.body].reverse()) {
      if (field.type !== 'PropertyDefinition' || field.computed || field.key.type !== 'Identifier') continue;
      body = body.slice(0, field.key.start - start) + JSON.stringify(field.key.name) + body.slice(field.key.end - start);
    }
    return canonicalHelper(`function definition() { return ${body.replace(/^class\s+FsSafeError\b/, 'class')}; }`);
  };
  if (classBody(actualErrors, actualClass[0]) !== classBody(expectedErrors, expectedClass[0]))
    throw new Error('Bundled publication native error class changed');
  verifyInlineFunction(actualErrors, 'categorizeFsSafeError', aliases, expectedErrors, 'categorizeFsSafeError');
  aliases.set(errorClassName, fsSafeError);

  const pathExists = ownerReference(installer, 'pathExists');
  verifyInlineFunction(bundleModule(source, 'dist/fs-safe-DbMlAPjw.mjs'), pathExists, aliases, facade, 'pathExists');
  aliases.set(pathExists, '__publication_native_pathExists');
  expectedAliases.set('pathExists', '__publication_native_pathExists');
  if (normalizedOwner(source, name, aliases) !== normalizedOwner(expected, name, expectedAliases))
    throw new Error(`Bundled publication owner changed: ${name}`);
}

function verifyBundle(source, expectedSources, root) {
  const aliases = moduleAliases(source);
  // The bundle also imports Node's realpathSync. Bind only the fs-safe wrapper.
  const realpath = bundleModule(source, FS_SAFE_DIST + 'realpath.js');
  const wrappers = [...realpath.matchAll(
    /\b(realpathSync\d*) = Object\.assign\(\((\w+)\) => resolve\(\2, false\), \{\s*native: \((\w+)\) => resolve\(\3, true\)\s*\}\);/gu,
  )];
  if (wrappers.length !== 1) throw new Error('Bundled fs-safe realpath wrapper changed');
  aliases.set(wrappers[0][1], '__native_fs_safe_realpathSync');

  verifyBundledInstaller(source, expectedSources.install, new Map(aliases), root);
  verifyNativeSupportBindings(source, fs.readFileSync(SUPPORT_SOURCE, 'utf8'), findMatchingDelimiter);
  for (const [name, expected] of Object.entries(NATIVE_BINDINGS)) {
    const owner = 'copyEntryWithManifest';
    const matches = [...new Set([...functionBody(source, owner).matchAll(new RegExp(`\\b(${name}(?:\\$\\d+|\\d+)?)(?=\\s*\\()`, 'g'))].map(match => match[1]))];
    if (matches.length !== 1 ||
        normalizedOwner(source, matches[0], aliases) !== normalizedOwner('import fsSync from "node:fs";\n' + expected, name, moduleAliases('import fsSync from "node:fs";\n' + expected)))
      throw new Error(`Bundled publication native binding changed: ${name}`);
  }
  for (const [kind, names] of Object.entries({
    move: ['movePathWithCopyFallback', 'copyEntryWithManifest'],
    guard: ['guardedRename'],
    filesystem: ['movePackageRoot'], plugin: ['installPluginDirectoryIntoExtensions'],
  })) for (const name of names) {
    const expected = expectedSources[kind];
    if (normalizedOwner(source, name, aliases) !== normalizedOwner(expected, name, moduleAliases(expected)))
      throw new Error(`Bundled publication owner changed: ${name}`);
  }
}

function processTargets(root, verify) {
  const packageFile = path.join(root, 'node_modules/@openclaw/fs-safe/package.json');
  const metadata = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  if (metadata.name !== '@openclaw/fs-safe' || metadata.version !== '0.28.2')
    throw new Error('Windows publication requires pristine @openclaw/fs-safe@0.28.2');
  const plans = Object.entries(TARGETS).map(([kind, relative]) => {
    const file = path.join(root, relative);
    const source = fs.readFileSync(file, 'utf8');
    return { file, kind, source, next: transform(source, kind, relative) };
  });
  const support = path.join(root, 'dist/native-support', SUPPORT);
  const states = plans.map(plan => plan.source === plan.next);
  states.push(fs.existsSync(support));
  if (states.some(Boolean) && states.some(state => !state)) throw new Error('Mixed Windows publication capability; rebuild pristine runtime');
  if (verify && states.some(state => !state)) throw new Error('Windows plugin publication recovery missing');
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) {
    if (states.some(state => !state)) throw new Error('Rebuild Gateway bundle from patched pristine dependencies');
    verifyBundle(fs.readFileSync(bundle, 'utf8'), Object.fromEntries(plans.map(plan => [plan.kind, plan.next])), root);
  }
  if (fs.existsSync(support)) nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, true);
  if (!verify) nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE);
  return plans.flatMap(plan => !verify && writeIfChanged(plan.file, plan.source, plan.next) ? [path.relative(root, plan.file)] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, verifyBundle, functionBody, moduleAliases, normalizedOwner, TARGETS, CHANGES, NATIVE_BINDINGS, CONTRACT, SUPPORT, SUPPORT_SOURCE },
};
