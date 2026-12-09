'use strict';

// Capability: bind a desktop terminal launch to its explicit workspace and close an exact viewer's PTY.
// Target: openclaw@2026.12.6 terminal RPCs omit cwd/shell/args and distinguish detach from close.
// Scope: authenticated local terminal open/close; catalog and remote launch decisions stay native.
// Safety: retain exact terminal ownership, viewer checks and native launch authorization.
// Remove when: native terminal RPCs support these launch/close options under the same custody.

const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, readRuntimeTextFile, replaceUnique, writeIfChanged } = require('./_patch-utils.js');

const CONTRACT = 'RUNTIME_SHARED_TERMINAL_LAUNCH_V2026_12_6';
const OWNERS = {
  'dist/src-D7LbnF-z.mjs': [
    ['const TerminalOpenParamsSchema=closedObject({',
      'const TerminalOpenParamsSchema=closedObject({\n' +
      '\tcwd: Type.Optional(NonEmptyString),\n' +
      '\tshell: Type.Optional(NonEmptyString),\n' +
      '\targs: Type.Optional(Type.Array(Type.String(), { maxItems: 32 })),'],
    ['const TerminalCloseParamsSchema=closedObject({sessionId:NonEmptyString});',
      'const TerminalCloseParamsSchema=closedObject({ sessionId: NonEmptyString, terminate: Type.Optional(Type.Boolean()) });'],
    ['createProtocolValidator(TerminalOpenParamsSchema,isTerminalOpenParams)',
      'createProtocolValidator(TerminalOpenParamsSchema, value => Value.Check(TerminalOpenParamsSchema, value))'],
    ['createProtocolValidator(TerminalCloseParamsSchema,isTerminalCloseParams)',
      'createProtocolValidator(TerminalCloseParamsSchema, value => Value.Check(TerminalCloseParamsSchema, value))'],
  ],
  'dist/terminal-DOCSk1Q5.mjs': [
    ['const g=resolveTerminalOpenSpawnPlan(h.plan,d);',
      `const terminalLaunch = d ? {} : t;
  const g = {
    ...resolveTerminalOpenSpawnPlan(h.plan, d),
    ...(terminalLaunch.cwd ? { cwd: terminalLaunch.cwd } : {}),
    ...(terminalLaunch.shell ? { shell: terminalLaunch.shell, args: terminalLaunch.args ?? [] } : {}),
  };`],
    ['...t.sessionKey?{sessionKey:t.sessionKey}:{},cols:t.cols,rows:t.rows,',
      '...t.sessionKey ? { sessionKey: t.sessionKey } : {},\n' +
      '\t\t\tcwd: t.cwd, shell: t.shell, args: t.args,\n\t\t\tcols: t.cols, rows: t.rows,'],
    ['"terminal.close":terminalSessionHandler(`terminal.close`,validateTerminalCloseParams,(e,t,n)=>e.close(t,n.sessionId)),',
      '"terminal.close": terminalSessionHandler("terminal.close", validateTerminalCloseParams, (e, t, n) => e.close(t, n.sessionId, n.terminate === true)),'],
  ],
  'dist/session-manager-BdjAQKcs.mjs': [
    ['close(e,t){const n=this.sessions.get(t);',
      'close(e, t, terminate = false) {\n\t\tconst n = this.sessions.get(t);'],
    ['if(!n.viewers.has(e))return false;if(n.unadoptedViewerConnId===e){',
      'if (!n.viewers.has(e)) return false;\n\t\t\tif (terminate === true || n.unadoptedViewerConnId === e) {'],
  ],
};

function transform(source, file, edits) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const marker = source.includes(CONTRACT);
  const current = edits.map(([, after]) => source.split(after).length === 2);
  if (marker || current.some(Boolean)) {
    assertCurrentPatchContract(source, CONTRACT, file);
    if (!current.every(Boolean)) throw new Error(`${file}: partial terminal RPC capability`);
    return source;
  }
  const updated = edits.reduce((bytes, [before, after]) => replaceUnique(bytes, before, after, file), source);
  return `// ${CONTRACT}\n` + updated;
}

function verifyBundle(source) {
  const openValidator = /createProtocolValidator\(TerminalOpenParamsSchema,\s*\(?([\w$]+)\)?\s*=>\s*(Value\d*|value_exports)\.Check\(TerminalOpenParamsSchema,\s*\1\)\)/u.exec(source);
  const closeValidator = /createProtocolValidator\(TerminalCloseParamsSchema,\s*\(?([\w$]+)\)?\s*=>\s*(Value\d*|value_exports)\.Check\(TerminalCloseParamsSchema,\s*\1\)\)/u.exec(source);
  const bundledValue = /\/\/ [^\n]*node_modules\/typebox\/build\/value\/value\.mjs\s+var value_exports = \{\};\s*__export\(value_exports, \{[^}]+\bCheck: \(\) => Check\d*\b/u;
  const closeCustody = /close\(([\w$]+), ([\w$]+), (terminate\d*) = false\) \{\s*const ([\w$]+) = this\.sessions\.get\(\2\);\s*if \(!\4\) return false;\s*if \(\4\.owner\?\.kind === [`"]agent[`"]\) \{\s*if \(!\4\.viewers\.has\(\1\)\) return false;\s*if \(\3 === true \|\| \4\.unadoptedViewerConnId === \1\)/u;
  if (!openValidator || !closeValidator || openValidator[2] !== closeValidator[2] ||
      (openValidator[2] === 'value_exports' && !bundledValue.test(source)) ||
      !/args: terminalLaunch\.args \?\? \[\]/u.test(source) ||
      !/"terminal.close": terminalSessionHandler\("terminal.close", validateTerminalCloseParams, [^\n]+\.close\([^\n]+\.terminate === true\)\)/u.test(source) ||
      !closeCustody.test(source)) {
    throw new Error('Bundled terminal launch/close capability is incomplete');
  }
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const plans = Object.entries(OWNERS).map(([relative, edits]) => {
    const file = path.join(root, relative);
    const before = readRuntimeTextFile(file);
    return { file, relative, before, after: transform(before, relative, edits) };
  });
  const pending = plans.filter(({ before, after }) => before !== after);
  const bundled = fs.existsSync(bundle);
  if (pending.length && (verify || bundled || pending.length !== plans.length))
    throw new Error('Incomplete native terminal launch and close capability');
  if (bundled) verifyBundle(readRuntimeTextFile(bundle));
  return pending.filter(({ file, before, after }) => writeIfChanged(file, before, after))
    .map(({ relative }) => relative);
}

module.exports = { applyPatch: root => processTargets(root, false), verifyPatch: root => processTargets(root, true) };
