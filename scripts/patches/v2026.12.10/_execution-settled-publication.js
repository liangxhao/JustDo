'use strict';

// A native cancellation reservation owns the immediate client notification,
// while the same execution's producer still owns its later settled terminal.
const crypto = require('node:crypto');
const acorn = require('acorn');
const ts = require('typescript');
const { canonicalHelper, extractNativeFunction } = require('../../openclaw/native-support-contract.cjs');
const { findMatchingDelimiter } = require('./_patch-utils.js');

const MARKER = 'RUNTIME_EXECUTION_SETTLED_PUBLICATION_V2026_12_10';
const names = ['reserveAgentTerminalEvent', 'enrichAgentEvent'];
const hashes = {
  "reserveAgentTerminalEvent": {
    "pristine": "a5bbf4e9f2b8b7a188edae74a98def1b3b895f5976337fab5b39111684aac2a4",
    "patched": "4bb07add7d8fc0fae2ae8a61da194bc9facf58574a3a5565c3672a88a319fa22"
  },
  "enrichAgentEvent": {
    "pristine": "3185ce6ab47144a3812c267a179c104db220bed1437a10c23f6c506d00c0f16d",
    "patched": "930b7c59c62cc3ca8374a0f697f56230d40f05903568c142c109be4bb1083ed5"
  }
};
const nativeNames = [
  ...names, 'getAgentRunContext', 'captureAgentRunTerminalPersistence', 'getAgentRunLifecycleGeneration', 'withAgentRunLifecycleGeneration',
  'captureAgentRunLifecycleGeneration', 'recordAgentEventRouting', 'resolveAgentEventRouting',
  'getAgentEventState', 'getAgentEventExecutionContext', 'dispatchAgentEvent',
  'hasInvalidLifecycleStartTimestamp', 'recordAgentRunModel', 'recordExecutionActivity',
  'isDefinitiveRunLifecycle', 'AGENT_EVENT_ROUTING_FIELDS',
];

function extract(source, name, file) {
  const fn = extractNativeFunction(source, name, findMatchingDelimiter, true);
  if (!fn) throw new Error(`${file}: exact synchronous native ${name} is required`);
  let previous;
  for (const token of acorn.tokenizer(source, { ecmaVersion: 'latest', sourceType: 'module' })) {
    if (token.start >= fn.start) break;
    previous = token;
  }
  if (previous?.type.label === 'name' && previous.value === 'async')
    throw new Error(`${file}: exact synchronous native ${name} is required`);
  return fn;
}

function canonical(body) {
  const filename = 'publication.mjs';
  const ast = ts.createSourceFile(filename, body, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true, target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = file => file === filename ? ast : undefined;
  const checker = ts.createProgram([filename], options, host).getTypeChecker();
  const bindings = new Map();
  function bind(name) {
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol && !bindings.has(symbol)) bindings.set(symbol, `__executionBinding${bindings.size}`);
    } else if (ts.isBindingPattern(name)) {
      for (const element of name.elements) if (ts.isBindingElement(element)) bind(element.name);
    }
  }
  function collect(node) {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) bind(node.name);
    if (ts.isFunctionDeclaration(node) && node.parent !== ast && node.name) bind(node.name);
    ts.forEachChild(node, collect);
  }
  collect(ast);
  const transformed = ts.transform(ast, [context => {
    function visit(node) {
      if (ts.isShorthandPropertyAssignment(node)) {
        const symbol = checker.getShorthandAssignmentValueSymbol(node);
        return ts.factory.createPropertyAssignment(node.name.text,
          ts.factory.createIdentifier(bindings.get(symbol) ?? node.name.text));
      }
      if (ts.isBindingElement(node) && !node.propertyName && !node.dotDotDotToken &&
        ts.isIdentifier(node.name) && ts.isObjectBindingPattern(node.parent))
        return ts.factory.updateBindingElement(node, node.dotDotDotToken,
          ts.factory.createIdentifier(node.name.text), ts.visitNode(node.name, visit),
          node.initializer && ts.visitNode(node.initializer, visit));
      if (ts.isIdentifier(node) &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
        !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
        !(ts.isBindingElement(node.parent) && node.parent.propertyName === node)) {
        const local = bindings.get(checker.getSymbolAtLocation(node));
        if (local) return ts.factory.createIdentifier(local);
        const native = nativeNames.find(name => node.text === name ||
          new RegExp(`^${name}(?:\\$\\d+|\\d+)$`, 'u').test(node.text));
        if (native) return ts.factory.createIdentifier(native);
      }
      return ts.visitEachChild(node, visit, context);
    }
    return root => ts.visitNode(root, visit);
  }]);
  try {
    return canonicalHelper(ts.createPrinter({ removeComments: true }).printFile(transformed.transformed[0]));
  } finally { transformed.dispose(); }
}

function hash(body) {
  return crypto.createHash('sha256').update(canonical(body)).digest('hex');
}

function replaceOne(body, before, after, file) {
  const position = body.indexOf(before);
  if (position < 0 || body.indexOf(before, position + 1) !== -1)
    throw new Error(`${file}: native terminal publication topology changed`);
  return body.slice(0, position) + after + body.slice(position + before.length);
}

function patchBody(body, name, file) {
  if (name === 'reserveAgentTerminalEvent') {
    const pending = `if (!o.terminalPublication) {
      o.terminalPublication = s;
      const routing = i.routing;
      const identity = routing && {
        runId: t,
        lifecycleGeneration: i.ownedLifecycleGeneration,
        sessionId: routing.sessionId,
        sessionKey: routing.sessionKey,
        agentId: routing.agentId
      };
      if (identity && Object.values(identity).every(value => typeof value === 'string' && value.trim())) {
        o.pendingExecutionSettlement = { publication: s, identity: Object.freeze(identity) };
      }
    }`;
    const release = `if (o.terminalPublication === s) {
      delete o.terminalPublication;
      if (o.pendingExecutionSettlement?.publication === s) delete o.pendingExecutionSettlement;
    }`;
    const reserved = replaceOne(body, 'o.terminalPublication??=s;', pending, file);
    return replaceOne(reserved, 'if(o.terminalPublication===s)delete o.terminalPublication', release, file);
  }
  body = replaceOne(body, 'const e=i??Symbol(`agent lifecycle publication`);',
    'const e=i??Symbol(`agent lifecycle publication`);\nconst explicitExecutionGeneration = w.lifecycleGeneration;', file);
  return replaceOne(body, 'if(t||m.terminalPublication&&m.terminalPublication!==e)return false;t=true;',
    `const pending = m.pendingExecutionSettlement;
      const settled = (h.phase === 'end' || h.phase === 'error') && h.executionSettled === true;
      const late = settled && pending && pending.publication === m.terminalPublication &&
        w.runId === pending.identity.runId &&
        explicitExecutionGeneration === pending.identity.lifecycleGeneration &&
        f === pending.identity.lifecycleGeneration && S === pending.identity.lifecycleGeneration &&
        x === pending.identity.sessionId && b === pending.identity.sessionKey && C === pending.identity.agentId;
      if (t || (m.terminalPublication && m.terminalPublication !== e && !late)) return false;
      t = true;
      if (settled && pending) delete m.pendingExecutionSettlement;`, file);
}

function assertExecutionSettledPublication(source, file = '<runtime>') {
  for (const name of names)
    if (hash(extract(source, name, file).body) !== hashes[name].patched)
      throw new Error(`${file}: native settled-publication semantics changed (${name})`);
}

function transformExecutionSettledPublication(source, file = '<runtime>') {
  const functions = names.map(name => ({ name, ...extract(source, name, file) }));
  const states = functions.map(fn => {
    const actual = hash(fn.body);
    if (actual === hashes[fn.name].patched) return 'patched';
    if (actual === hashes[fn.name].pristine) return 'pristine';
    throw new Error(`${file}: historical or partial native settled publication; rebuild pristine runtime`);
  });

  if (states.every(state => state === 'patched')) return source;
  if (states.some(state => state !== 'pristine') || source.includes(MARKER) ||
    source.includes('pendingExecutionSettlement'))
    throw new Error(`${file}: mixed native settled publication; rebuild pristine runtime`);
  let result = source;
  for (const fn of functions.sort((a, b) => b.start - a.start))
    result = result.slice(0, fn.start) + `/*${MARKER}*/\n` + patchBody(fn.body, fn.name, file) + result.slice(fn.end);

  assertExecutionSettledPublication(result, file);
  return result;
}

module.exports = {
  transformExecutionSettledPublication, assertExecutionSettledPublication,
  __testing: { extract, canonical, hash, patchBody, names },
};
