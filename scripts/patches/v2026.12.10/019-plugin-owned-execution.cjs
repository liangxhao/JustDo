'use strict';

// Capability: durable exact plugin execution facts and run-owned tool cleanup.
// Target: pristine openclaw@2026.12.10 plugin SDK, run dispatch, registry and tool lifetime seams.
// Scope: trusted in-process SDK, existing native registry/session custody.
// Safety: preserve native execution ownership, authority, exact settlement and uncertain-launch boundaries.
// Remove when: upstream supplies equivalent settlement and cleanup evidence.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { transformExecutionSettledPublication } = require('./_execution-settled-publication.js');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const {
  assertCurrentPatchContract,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  normalizeJustDoGatewayBundle,
  writeIfChanged,
  nativeSupportModule,
  nativeSupportImport,
} = require('./_patch-utils.js');
const {
  createPluginOwnedExecutionRuntime,
} = require('../../../src/main/openclaw/runtime/native-support/plugin-owned-execution-controller.mjs');
const helpers = createPluginOwnedExecutionRuntime(null);
const CONTRACT = 'RUNTIME_PLUGIN_OWNED_EXECUTION_V2026_12_10';
const SUPPORT = 'plugin-owned-execution-controller.mjs';
const SUPPORT_PATH = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const SESSION_CURRENT = './session-entry-current-check-CMpPVLoN.mjs';
const SESSION_AUTHORITY = './session-source-authority-B6UzfZWA.mjs';
const ACP_META = './session-meta-readonly-B7how0Pk.mjs';
const CODE_MODE_CONTROL_TOOLS = 'code-mode-control-tools-DHD1gAVa.mjs';
const CODE_MODE_HOOK = 'getCodeModeExecBeforeHookMetadata';
const TOOL_METADATA = 'agent-tool-metadata-4BoMMUsl.mjs';
const names = Object.keys(helpers);
const nativeDependencies = [
  'captureSessionEntryCurrentCheckAsyncInternal',
  'resolveSubagentChildSessionOwner',
  'readRuntimeConfig',
  'composeSessionSourceAssertion',
  'prepareSubagentRunsByRunIds',
  'getAgentEventLifecycleGeneration',
  'subagentRuns',
  'classifySubagentTerminalOutcome',
  'buildAgentRunTerminalOutcomeFromLifecycleEvent',
  'captureOpenClawStateWorkerContext',
  'mutateSubagentRuns',
  'getCurrentSubagentRunOwner',
  'isSameSubagentRunOwner',
  'isDeepStrictEqual',
  'SubagentRegistryWriteError',
];
const nativeBinding = `createPluginOwnedExecutionRuntime({ ${nativeDependencies
  .map(name => `get ${name}() { return ${name}; }`)
  .join(', ')} })`;
const helperSource = `const justDoPluginExecutionBindings = ${nativeBinding};\nconst { ${names.join(', ')} } = justDoPluginExecutionBindings;`;

function assertSupportBinding(source, file) {
  const ast = ts.createSourceFile(
    'binding.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const binding = one(
    ast,
    node =>
      ts.isVariableDeclaration(node) &&
      /^justDoPluginExecutionBindings\d*$/.test(node.name.getText(ast)),
    'native execution support binding',
  );
  const aliases =
    source
      .match(/import\s*\{\s*isDeepStrictEqual\s+as\s+([\w$]+)\s*\}\s*from\s*["']node:util["']/g)
      ?.map(declaration => declaration.match(/as\s+([\w$]+)/)[1]) ?? [];
  const sourceAuthorityAliases = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']*session-source-authority-B6UzfZWA\.mjs)["']/g)]
    .flatMap(match => match[1].split(',').map(specifier => /^\s*c as (composeSessionSourceAssertion\d+)\s*$/.exec(specifier)?.[1]))
    .filter(Boolean);
  const configAliases = new Set(ast.statements.flatMap(statement => {
    if (!isGatewayBundlePath(file) || !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== './dist/runtime-snapshot-l2LrA72u.mjs') return [];
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.filter(specifier => specifier.propertyName?.text === 'h')
      .map(specifier => specifier.name.text);
  }));
  const initializer =
    binding.initializer ??
    (isGatewayBundlePath(file)
      ? one(
          ast,
          node =>
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            node.left.getText(ast) === binding.name.getText(ast),
          'native execution support initialization',
        ).right
      : undefined);
  if (!initializer) throw new Error(`${file}: native execution support initializer missing`);
  const actual = initializer
    .getText(ast)
    .replace(/\bisDeepStrictEqual\d+\b/g, alias =>
      aliases.includes(alias) ? 'isDeepStrictEqual' : alias,
    ).replace(/\bcomposeSessionSourceAssertion\d+\b/g, alias =>
      sourceAuthorityAliases.includes(alias) ? 'composeSessionSourceAssertion' : alias)
    .replace(/\breadRuntimeConfig\d+\b/g, alias =>
      configAliases.has(alias) ? 'readRuntimeConfig' : alias,
    );
  if (
    canonicalHelper(`function binding(){return ${actual};}`) !==
    canonicalHelper(`function binding(){return ${nativeBinding};}`)
  )
    throw new Error(`${file}: historical or partial native execution support binding`);
  if (isGatewayBundlePath(file)) {
    editFunction(source, 'createPluginOwnedExecutionRuntime', body => {
      if (canonicalHelper(body) !== canonicalHelper(createPluginOwnedExecutionRuntime.toString()))
        throw new Error(`${file}: native execution support implementation changed`);
      return body;
    });
  } else if (
    !source.includes(
      `import { createPluginOwnedExecutionRuntime } from "${nativeSupportImport(file, SUPPORT)}";`,
    )
  ) {
    throw new Error(`${file}: native execution support import changed`);
  }
}
const signatures = [
  'createGatewaySubagentRuntime',
  'createSubagentRegistrationRecord',
  'createSubagentRegistryListener',
  'planCleanupBookkeeping',
  'createSyntheticPluginRuntimeClient',
  'resolveInProcessGatewayDispatch',
  'registerPluginSubagentRunFromGateway',
  'assembleOpenClawCodingTools',
  'createOpenClawCodingToolsInternalAsync',
  'createUnavailableSubagentRuntime',
  'createDeferredGatewaySubagentRuntime',
  'createPluginRuntimeResolver',
  'executeAgentRun',
  'prepareAgentRunDispatch',
  'dispatchAgentRunFromGateway',
  'runAgentAttempt',
  'resolveEmbeddedRunModelSetup',
  'selectEmbeddedRunHarness',
  'prepareEmbeddedRunRuntime',
  'getCodeModeExecBeforeHookMetadata',
];

function nodes(root, predicate) {
  const found = [];
  function visit(node) {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return found;
}
function one(root, predicate, label) {
  const found = nodes(root, predicate);
  if (found.length !== 1) throw new Error(`${label}: topology changed (${found.length})`);
  return found[0];
}
function property(node, name) {
  return (
    ts.isObjectLiteralExpression(node) && node.properties.find(p => p.name?.getText() === name)
  );
}
function objectAt(call, index) {
  const object = call.arguments[index];
  if (!object || !ts.isObjectLiteralExpression(object))
    throw new Error('Plugin execution object boundary changed');
  return object;
}
const functionSignature = (name, source = '') =>
  name === 'assembleOpenClawCodingTools' && source.includes('function*assembleOpenClawCodingTools(')
    ? 'function*assembleOpenClawCodingTools('
    : `function${name === 'assembleOpenClawCodingTools' ? '*' : ''} ${name}(`;
function editFunction(source, name, edit) {
  const signature = functionSignature(name, source);
  const start = source.indexOf(signature);
  if (start < 0 || source.indexOf(signature, start + 1) >= 0)
    throw new Error(`${name}: topology changed`);
  const paren = source.indexOf('(', start);
  const close = findMatchingDelimiter(source, paren, '(', ')', name);
  const open = source.indexOf('{', close);
  const end = findMatchingDelimiter(source, open, '{', '}', name);
  return source.slice(0, start) + edit(source.slice(start, end + 1)) + source.slice(end + 1);
}

// AST-selected offset edits retain upstream code and minified local names.
function transformFunction(body, name, registry, normalizeCodeModeToolName = 'normalizeToolPolicyName') {
  const sf = ts.createSourceFile(
    'execution.mjs',
    body,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const fn = sf.statements[0];
  if (!ts.isFunctionDeclaration(fn)) throw new Error(`${name}: declaration changed`);
  const args = fn.parameters.map(p => p.name.getText(sf));
  const edits = [];
  const text = node => node.getText(sf);
  const add = (at, value) => edits.push({ start: at, end: at, value });
  const replace = (node, value) => edits.push({ start: node.getStart(sf), end: node.end, value });
  const has = marker => body.includes(marker);
  const callNamed = callee =>
    one(fn, n => ts.isCallExpression(n) && text(n.expression) === callee, `${name}/${callee}`);
  const addProperty = (object, value) => add(object.properties.pos, `${value},`);
  const calls = nodes(fn, ts.isCallExpression);
  if (name === 'getCodeModeExecBeforeHookMetadata') {
    const addition = `if (isCodeModeControlTool(${args[0]}.tool) && ${normalizeCodeModeToolName}(${args[0]}.tool.name) === CODE_MODE_WAIT_TOOL_NAME) return { toolKind: "code_mode_wait" };`;
    if (!has('code_mode_wait')) add(fn.body.statements.pos, addition);
    else if (!normalizeJustDoGatewayBundle(body).includes(normalizeJustDoGatewayBundle(addition)))
      throw new Error('Partial native Code Mode wait identity');
  }
  if (name === 'createSubagentRegistrationRecord') {
    const object = objectAt(callNamed('normalizeSubagentRunState'), 0);
    const addition = `...${args[0]}.justDoPluginExecution ? { justDoPluginExecution: { ...${args[0]}.justDoPluginExecution, epoch: ${args[1]}.lifecycleGeneration, acceptedAt: ${args[1]}.now, executionSettled: false, cleanupSettled: false } } : {}`;
    if (!has('justDoPluginExecution')) addProperty(object, addition);
    else if (!normalizeJustDoGatewayBundle(body).includes(normalizeJustDoGatewayBundle(addition)))
      throw new Error('Partial plugin registration record');
  }
  if (name === 'registerPluginSubagentRunFromGateway') {
    if (!has('let justDoPluginExecution')) {
      const guard = calls.find(c => text(c.expression) === `${args[0]}.assertCurrent` && ts.isVariableDeclaration(c.parent));
      if (!guard) throw new Error('Plugin registration admission guard changed');
      // The minified worker joins this guard and adoption with a comma. Replace
      // the expression itself with a guarded initializer, without breaking it.
      const initialized = `((admittedSessionEntry) => { justDoPluginExecution = justDoCreatePluginExecution(${args[0]}, admittedSessionEntry); return admittedSessionEntry; })(${args[0]}.assertCurrent())`;
      add(fn.body.statements.pos, `let justDoPluginExecution;`);
      if (registry.startsWith('Promise.resolve({')) replace(guard, initialized);
      else {
        add(fn.body.statements.pos, `const { justDoCreatePluginExecution } = await ${registry};`);
        replace(guard, initialized);
      }
      const registration = one(
        fn,
        n =>
          ts.isCallExpression(n) &&
          n.arguments[0] &&
          property(n.arguments[0], 'cleanup') &&
          property(n.arguments[0], 'expectsCompletionMessage'),
        'plugin registration',
      );
      addProperty(objectAt(registration, 0), 'justDoPluginExecution');
      const adoptions = nodes(
        fn,
        n =>
          ts.isCallExpression(n) &&
          n.arguments[0] &&
          property(n.arguments[0], 'childSessionKey') &&
          property(n.arguments[0], 'admissionSessionEffects') &&
          !property(n.arguments[0], 'cleanup'),
      );
      if (adoptions.length !== 2) throw new Error('Native plugin paused adoption topology changed');
      for (const adoption of adoptions)
        replace(adoption, `(justDoPluginExecution ? false : ${text(adoption)})`);
    } else if (!has('justDoPluginExecution = justDoCreatePluginExecution'))
      throw new Error('Partial plugin registration admission');
  }
  if (name === 'createSubagentRegistryListener' && !has('justDoObservePluginLifecycle')) {
    const entry = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isCallExpression(n.initializer) &&
        ts.isPropertyAccessExpression(n.initializer.expression) &&
        n.initializer.expression.name.text === 'get' &&
        n.initializer.arguments[0] &&
        /\.runId$/.test(text(n.initializer.arguments[0])),
      'lifecycle exact entry',
    );
    const event = text(entry.initializer.arguments[0]).slice(0, -6);
    const branch = one(
      fn,
      n =>
        ts.isIfStatement(n) &&
        ts.isBinaryExpression(n.expression) &&
        ts.isStringLiteralLike(n.expression.right) &&
        n.expression.right.text === 'start',
      'lifecycle start',
    );
    add(branch.thenStatement.statements.pos, `await justDoObservePluginLifecycle(${text(entry.name)}, ${event});`);
    const terminal = one(fn, node => ts.isExpressionStatement(node) &&
      ts.isBinaryExpression(node.expression) &&
      node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      text(node.expression.left) === text(entry.name), 'terminal registry preimage');
    const preceding = terminal.parent.statements[terminal.parent.statements.indexOf(terminal) - 1];
    const observed = text(terminal.expression.right);
    if (!preceding || !ts.isIfStatement(preceding) || !text(preceding.expression).includes(`${observed}.execution.startedAt`))
      throw new Error('Native attempt timestamp check changed');
    add(preceding.getStart(sf), `await justDoObservePluginLifecycle(${observed}, ${event});\n`);
  }
  if (name === 'planCleanupBookkeeping' && !has('canRetainManagedExecutionReceipt')) {
    const isLiteralComparison = (node, property, operator, value) =>
      ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === property && node.operatorToken.kind === operator &&
      ts.isStringLiteralLike(node.right) && node.right.text === value;
    const killedRetirement = one(fn, node => ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      isLiteralComparison(node.left, 'endedReason', ts.SyntaxKind.EqualsEqualsEqualsToken, 'subagent-killed') &&
      isLiteralComparison(node.right, 'suppressAnnounceReason', ts.SyntaxKind.ExclamationEqualsEqualsToken, 'killed') &&
      text(node.left.left.expression) === args[0] && text(node.right.left.expression) === args[0],
      'managed keep receipt retirement');
    let cleanupBranch = killedRetirement;
    while (ts.isParenthesizedExpression(cleanupBranch.parent)) cleanupBranch = cleanupBranch.parent;
    const cleanupAlternatives = cleanupBranch.parent;
    if (!ts.isBinaryExpression(cleanupAlternatives) ||
        cleanupAlternatives.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
        cleanupAlternatives.right !== cleanupBranch)
      throw new Error('Native cleanup transition owner changed');
    replace(killedRetirement, `(!canRetainManagedExecutionReceipt(${args[0]}) && (${text(killedRetirement)}))`);
  }
  if (name === 'executeAgentRun' && !has('justDoCloseManagedRun')) {
    const execution = one(
      fn.body,
      n => ts.isTryStatement(n) && n.parent === fn.body && n.finallyBlock,
      'physical execution finalizer',
    );
    add(
      execution.finallyBlock.statements.pos,
      `try { const { justDoFinishManagedRun: justDoCloseManagedRun } = await ${registry}; await justDoCloseManagedRun(${args[0]}.runId); } finally {`,
    );
    add(execution.finallyBlock.end - 1, '}');
  }
  if (name === 'prepareAgentRunDispatch' && !has('justDoAssertManagedPlacement')) {
    const admission = callNamed(`${args[0]}.acquireGatewayWorkAdmission`);
    const runtime = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        ts.isAwaitExpression(n.initializer) &&
        ts.isCallExpression(n.initializer.expression) &&
        normalizeJustDoGatewayBundle(text(n.initializer.expression)) === normalizeJustDoGatewayBundle( `resolveAgentRunAdmissionModel(${args[0]})`),
      'native resolved runtime',
    );
    const selected = one(
      fn,
      n => ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) &&
        n.initializer && text(n.initializer) === text(runtime.name),
      'resolved runtime binding',
    );
    const binding = selected.name.elements.find(
      n => (n.propertyName ?? n.name).getText(sf) === 'resolvedRuntime',
    );
    if (!binding) throw new Error('Native runtime admission binding changed');
    replace(
      admission,
      `(${args[0]}.client?.internal?.justDoManagedToolsLifetime === "run" ? await justDoAssertManagedPlacement(true, ${args[0]}.context, ${args[0]}.getAdmittedSessionId(), ${text(binding.name)}.harness, await readAcpSessionMetaForEntryAsync({sessionKey:${args[0]}.resolvedSessionKey, agentId:${args[0]}.activeSessionAgentId, entry:${args[0]}.sessionEntry})) : undefined, ${text(admission)})`,
    );
  }
  if (name === 'dispatchAgentRunFromGateway' && !has('justDoAssertManagedPlacement')) {
    const invoke = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isArrowFunction(n.initializer) &&
        ts.isCallExpression(n.initializer.body) &&
        text(n.initializer.body).includes('agentCommandFromGatewayIngress'),
      'actual native invocation',
    );
    const original = text(invoke.initializer.body);
    replace(
      invoke.initializer,
      `async () => { if (justDoManagedRunEnabled(${args[0]}.runId)) { const managedAcp = await readAcpSessionMetaForEntryAsync({sessionKey:${args[0]}.ingressOpts.sessionKey, agentId:${args[0]}.ingressOpts.agentId}); await justDoAssertManagedPlacement(true, ${args[0]}.context, ${args[0]}.ingressOpts.sessionId, "openclaw", managedAcp); assertCurrent(); } return ${original}; }`,
    );
  }
  if (name === 'runAgentAttempt' && !has('justDoRequireManagedHarness')) {
    const cli = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isConditionalExpression(n.initializer) &&
        ts.isCallExpression(n.initializer.whenFalse) &&
        text(n.initializer.whenFalse.expression) === 'resolveRunEntryCliRuntime',
      'actual CLI resolution',
    );
    replace(
      cli.initializer,
      `((value) => { if (value.useCliExecution) justDoRequireManagedHarness(${args[0]}.runId, {id:"cli"}); return value; })(${text(cli.initializer)})`,
    );
  }
  if (
    ['resolveEmbeddedRunModelSetup', 'selectEmbeddedRunHarness'].includes(name) &&
    !has('justDoRequireManagedHarness')
  ) {
    const selected = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        text(n.initializer).includes('selectAgentHarness('),
      `${name}/selected actual harness`,
    );
    replace(
      selected.initializer,
      `justDoRequireManagedHarness(${args[0]}.runParams.runId, ${text(selected.initializer)})`,
    );
  }
  if (name === 'prepareEmbeddedRunRuntime' && !has('justDoRequireManagedHarness')) {
    const snapshots = nodes(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isCallExpression(n.initializer) &&
        ts.isPropertyAccessExpression(n.initializer.expression) &&
        n.initializer.expression.name.text === 'snapshot' &&
        n.initializer.arguments.length === 0,
    );
    const initial = snapshots.find(node => node.parent.parent.parent === fn.body.statements.find(ts.isTryStatement)?.tryBlock);
    const replacement = snapshots.find(node => {
      const statement = node.parent.parent;
      const statements = statement.parent.statements;
      return statements && /\.lastProfileId/.test(statements[statements.indexOf(statement) + 1]?.getText(sf) ?? '');
    });
    if (!initial || !replacement || initial === replacement) throw new Error('Prepared and replacement harness reservation changed');
    for (const snapshot of [initial, replacement])
      add(snapshot.parent.parent.end, `\njustDoRequireManagedHarness(${args[0]}.runParams.runId, ${text(snapshot.name)}.agentHarness);`);
  }
  if (name === 'createSyntheticPluginRuntimeClient') {
    const object = one(
      fn,
      n => ts.isObjectLiteralExpression(n) && property(n, 'syntheticClient'),
      'synthetic plugin client',
    );
    if (!has('justDoManagedToolsLifetime'))
      addProperty(
        object,
        `...${args[0]}?.justDoManagedToolsLifetime === "run" ? { justDoManagedToolsLifetime: "run" } : {}`,
      );
  }
  if (name === 'resolveInProcessGatewayDispatch') {
    const client = objectAt(
      one(
        fn,
        n =>
          ts.isCallExpression(n) &&
          text(n.expression) === 'createSyntheticPluginRuntimeClient' &&
          n.arguments[0] &&
          property(n.arguments[0], 'agentRunTracking'),
        'synthetic dispatch client',
      ),
      0,
    );
    const merge = one(
      fn,
      n =>
        ts.isCallExpression(n) &&
        text(n.expression) === 'mergePluginRuntimeClientInternal' &&
        n.arguments[1] &&
        ts.isConditionalExpression(n.arguments[1]),
      'scoped plugin client',
    );
    const object = merge.arguments[1].whenTrue;
    if (!ts.isObjectLiteralExpression(object)) throw new Error('Scoped plugin metadata changed');
    if (!has('justDoManagedToolsLifetime')) {
      addProperty(client, `justDoManagedToolsLifetime: ${args[2]}?.justDoManagedToolsLifetime`);
      addProperty(
        object,
        `...${args[2]}?.justDoManagedToolsLifetime === "run" ? { justDoManagedToolsLifetime: "run" } : {}`,
      );
    } else if (!property(client, 'justDoManagedToolsLifetime'))
      throw new Error('Partial scoped plugin metadata');
  }
  if (name === 'createGatewaySubagentRuntime') {
    const object = one(
      fn,
      n =>
        ts.isObjectLiteralExpression(n) &&
        property(n, 'waitForRun') &&
        property(n, 'deleteSession'),
      'plugin SDK',
    );
    const run = property(object, 'run');
    const params = one(
      run,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isObjectLiteralExpression(n.initializer) &&
        n.initializer.properties.length === 1 &&
        ts.isSpreadAssignment(n.initializer.properties[0]),
      'SDK run params',
    );
    const p = text(params.name);
    const nativeCall = name => {
      const matches = new Set(nodes(run, node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        new RegExp(`^${name}\\d*$`).test(text(node.expression))).map(call => text(call.expression)));
      if (matches.size !== 1) throw new Error(`Native plugin SDK ${name} ownership changed`);
      return [...matches][0];
    };
    const contextReader = nativeCall('getInProcessGatewayRequestContext');
    const scopeReader = nativeCall('getPluginRuntimeGatewayRequestScope');
    const dispatchName = nativeCall('dispatchGatewayMethodInProcess');
    const dispatch = one(
      run,
      n => ts.isCallExpression(n) && text(n.expression) === dispatchName,
      'SDK agent dispatch',
    );
    const wire = objectAt(dispatch, 1);
    const options = objectAt(dispatch, 2);
    if (!has('Invalid plugin run timeoutSeconds.')) {
      // Insert at the method body boundary rather than a multi-declaration that
      // includes async side effects in minified copies. Validate the request.
      const r = text(run.parameters[0].name);
      add(
        run.body.statements.pos,
        `if (${r}.timeoutSeconds !== undefined && (!Number.isSafeInteger(${r}.timeoutSeconds) || ${r}.timeoutSeconds < 0)) throw new Error("Invalid plugin run timeoutSeconds."); if (${r}.managedToolsLifetime !== undefined && ${r}.managedToolsLifetime !== "run") throw new Error("Invalid plugin managedToolsLifetime.");`,
      );
      addProperty(
        wire,
        `...${p}.timeoutSeconds !== undefined ? { timeout: (() => { const cap = ${contextReader}(justDoGatewayResolver)?.getRuntimeConfig()?.agents?.defaults?.timeoutSeconds ?? 172800; return cap > 0 ? Math.min(${p}.timeoutSeconds || cap, cap) : ${p}.timeoutSeconds; })() } : {}`,
      );
      addProperty(
        options,
        `...${p}.managedToolsLifetime === "run" ? { justDoManagedToolsLifetime: "run" } : {}`,
      );
    } else if (
      !text(wire).includes('timeoutSeconds') ||
      !text(options).includes('justDoManagedToolsLifetime')
    )
      throw new Error('Partial SDK execution projection');
    if (!property(object, 'describeRun')) {
      add(
        fn.body.statements.pos,
        `const justDoGatewayResolver = ${args[0]}; const justDoGatewayLifetime = ${args[2]};`,
      );
      addProperty(
        object,
        `async describeRun(params) {
        const context = ${contextReader}(justDoGatewayResolver);
        const assertCurrent = () => { params.assertCurrent?.(); justDoGatewayLifetime?.throwIfAborted(); if (!context || ${contextReader}(justDoGatewayResolver) !== context) throw new Error("Plugin execution Gateway binding is unavailable."); };
        assertCurrent();
        const pluginId = ${scopeReader}()?.pluginId;
        const { justDoDescribePluginRun: describeOwnedRun } = await ${registry};
        assertCurrent();
        const result = await describeOwnedRun(params.runId, pluginId); assertCurrent(); return result;
      }`,
      );
      addProperty(
        object,
        `async cancelRun(params) {
        const context = ${contextReader}(justDoGatewayResolver);
        const assertCurrent = () => { params.assertCurrent?.(); justDoGatewayLifetime?.throwIfAborted(); if (!context || ${contextReader}(justDoGatewayResolver) !== context) throw new Error("Plugin execution Gateway binding is unavailable."); };
        assertCurrent();
        const pluginId = ${scopeReader}()?.pluginId;
        const { justDoDescribePluginRun: describeOwnedRun, justDoPreparePluginCancel: prepareOwnedCancel } = await ${registry};
        assertCurrent(); await describeOwnedRun(params.runId, pluginId); assertCurrent();
        const owned = await prepareOwnedCancel(params.runId, pluginId, assertCurrent);
        if (owned) try { await ${dispatchName}("sessions.abort", { key: owned.sessionKey, runId: params.runId, clearQueued: true }, { resolveGatewayContext: justDoGatewayResolver, pluginRuntimeOwnerId: pluginId, sessionMutationCommitGuard: owned.assertCurrent }); } finally { owned.release(); }
        assertCurrent(); const result = await describeOwnedRun(params.runId, pluginId); assertCurrent(); return { accepted: true, ...result };
      }`,
      );
    } else if (!property(object, 'cancelRun'))
      throw new Error('Partial SDK owned execution methods');
  }
  if (name === 'assembleOpenClawCodingTools' && !has('justDoRegisterManagedToolCleanup')) {
    const scope = one(
      fn,
      n =>
        ts.isVariableDeclaration(n) &&
        n.initializer &&
        ts.isCallExpression(n.initializer) &&
        text(n.initializer.expression) === 'resolveProcessToolScopeKey',
      'managed tool scope',
    );
    const guard = callNamed('registerOneShotExecScopeCleanup');
    if (text(guard.arguments[0]) !== args[0] || text(guard.arguments[1]) !== text(scope.name) ||
        !ts.isExpressionStatement(guard.parent)) throw new Error('Native one-shot cleanup binding changed');
    add(
      guard.parent.getStart(sf),
      `justDoRegisterManagedToolCleanup(${args[0]}, ${text(scope.name)}, registerOneShotExecScopeCleanup);`,
    );
    const policy = callNamed('projectAgentToolsExecPolicy');
    replace(
      policy,
      `justDoValidateManagedExecPolicy(${args[0]}?.runId, ${text(policy)}, ${args[0]}?.sandbox?.enabled)`,
    );
    const assembled = one(fn, node => ts.isVariableDeclaration(node) && node.initializer &&
      ts.isConditionalExpression(node.initializer) && text(node.initializer).includes('new Map(') &&
      text(node.initializer).includes('.values()'), 'merged prepared native tools');
    replace(
      assembled.initializer,
      `(${text(assembled.initializer)}).map(tool => justDoManagedRunEnabled(${args[0]}?.runId) && tool.name === "exec" ? copyAgentToolMetadata(tool, pinExecToolTarget(tool, {host:"gateway"})) : tool)`,
    );
  }
  if (name === 'createOpenClawCodingToolsInternalAsync' && !has('prepareManagedToolOptions')) {
    const assembly = callNamed('assembleOpenClawCodingTools');
    const options = assembly.arguments[0];
    if (!options || !ts.isObjectLiteralExpression(options))
      throw new Error('Async managed tools lost their native options preparation');
    const shared = one(
      fn,
      node => ts.isArrowFunction(node) && nodes(node, child => child === assembly).length === 1,
      'async native tool preparation owner',
    );
    if (shared.parameters.length !== 1 || !ts.isIdentifier(shared.parameters[0].name))
      throw new Error('Async native tool preparation owner binding changed');
    const caller = text(shared.parameters[0].name);
    const owner = assembly.parent;
    const drive = callNamed('prepareCodingToolAssemblyAsync');
    if (!ts.isVariableDeclaration(owner) || !ts.isReturnStatement(drive.parent) ||
        text(drive.arguments[0]) !== text(owner.name) || text(drive.arguments[1]) !== caller)
      throw new Error('Native managed assembly drive changed');
    edits.push({ start: owner.parent.parent.getStart(sf), end: drive.parent.end,
      value: `return prepareManagedToolOptions(${text(options)}, ${caller}.assertCurrent, (managedOptions) => { ${caller}.assertCurrent(); return prepareCodingToolAssemblyAsync(assembleOpenClawCodingTools(managedOptions, ${assembly.arguments.slice(1).map(text).join(', ')}), ${caller}); });` });
  }
  if (name === 'createUnavailableSubagentRuntime') {
    const object = one(
      fn,
      n => ts.isObjectLiteralExpression(n) && property(n, 'waitForRun'),
      'unavailable SDK',
    );
    if (!property(object, 'describeRun')) {
      addProperty(object, `describeRun: ${text(property(object, 'waitForRun').initializer)}`);
      addProperty(object, `cancelRun: ${text(property(object, 'waitForRun').initializer)}`);
    } else if (!property(object, 'cancelRun')) throw new Error('Partial unavailable SDK');
  }
  if (name === 'createDeferredGatewaySubagentRuntime' || name === 'createPluginRuntimeResolver') {
    const object = one(
      fn,
      n => ts.isObjectLiteralExpression(n) && property(n, 'waitForRun'),
      'deferred SDK',
    );
    if (!property(object, 'describeRun')) {
      const base = text(property(object, 'waitForRun').initializer);
      if (name === 'createPluginRuntimeResolver') {
        const initializer = property(object, 'waitForRun').initializer;
        if (!ts.isArrowFunction(initializer) || !ts.isCallExpression(initializer.body))
          throw new Error('Plugin scoped runtime boundary changed');
        const scope = text(initializer.body.expression);
        addProperty(
          object,
          `describeRun: ${base.replace(/\.waitForRun\(([\w$]+)\)/g, (_match, p) => `.describeRun({ ...${p}, assertCurrent: () => ${scope}(() => undefined) })`)}`,
        );
        addProperty(
          object,
          `cancelRun: ${base.replace(/\.waitForRun\(([\w$]+)\)/g, (_match, p) => `.cancelRun({ ...${p}, assertCurrent: () => ${scope}(() => undefined) })`)}`,
        );
      } else {
        addProperty(object, `describeRun: ${base.replace(/\.waitForRun\(/g, '.describeRun(')}`);
        addProperty(object, `cancelRun: ${base.replace(/\.waitForRun\(/g, '.cancelRun(')}`);
      }
    } else if (!property(object, 'cancelRun')) throw new Error('Partial deferred SDK');
  }
  let result = body;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  return result;
}

// Remove only this patch's own seams, then rebuild them from the native AST
// anchors. Comparing the complete normalized function also checks execution
// position: a short-circuited call or a call moved into a different branch cannot
// pass merely because its name remains present. Native code and other patches
// (including the prompt-budget hook) remain in the reconstructed function.
function assertCurrentFunction(body, name, registry, registryFile, file, normalizeCodeModeToolName, toolMetadataAliases) {
  // editFunction starts at "function", excluding an existing async prefix.
  // Restore it for parsing so await(a, b) remains an await/comma expression.
  const sf = ts.createSourceFile(
    'current.mjs',
    'async ' + body,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const text = node => node.getText(sf);
  const contains = (node, value) => text(node).includes(value);
  const isHelper = (expression, value) =>
    ts.isIdentifier(expression) && new RegExp(`^${value}\\d*$`).test(expression.text);
  const directCall = (expression, helper) => {
    while (ts.isAwaitExpression(expression) || ts.isParenthesizedExpression(expression))
      expression = expression.expression;
    return ts.isCallExpression(expression) && isHelper(expression.expression, helper);
  };
  const unwrapped = node => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  };
  let currentRegistry = registry;
  const registryImports = nodes(
    sf,
    node =>
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.name.elements.some(element =>
        /^justDo(?:CreatePluginExecution|FinishManagedRun|DescribePluginRun|PreparePluginCancel)$/.test(
          element.propertyName?.getText(sf) ?? element.name.getText(sf),
        ),
      ) &&
      node.initializer &&
      ts.isAwaitExpression(node.initializer),
  );
  for (const declaration of registryImports) {
    const actual = text(declaration.initializer.expression);
    const module = path.basename(registryFile, '.mjs').replace(/[^\w]/g, '_');
    const bundled = `Promise.resolve().then(() => (init_${module}(), ${module}_exports))`;
    if (
      ![registry, `import("./${registryFile}")`, bundled].some(
        expected =>
          canonicalHelper(`function load(){ return ${expected}; }`) ===
          canonicalHelper(`function load(){ return ${actual}; }`),
      )
    )
      throw new Error(`${file}: historical/partial ${name} registry ownership binding`);
    if (
      currentRegistry !== registry &&
      canonicalHelper(`function load(){ return ${currentRegistry}; }`) !==
        canonicalHelper(`function load(){ return ${actual}; }`)
    )
      throw new Error(`${file}: inconsistent ${name} registry ownership binding`);
    currentRegistry = actual;
  }
  const transformResult = ts.transform(sf, [
    context => {
      const visit = node => {
        // The inserted finally wrapper joins exact tool cleanup before retaining
        // the original native finalizer. Preserve that finalizer, not the wrapper.
        if (
          name === 'executeAgentRun' &&
          ts.isTryStatement(node) &&
          contains(node.tryBlock, 'justDoCloseManagedRun')
        ) {
          if (!node.finallyBlock) throw new Error(`${file}: partial managed execution finalizer`);
          return node.finallyBlock.statements.map(statement => ts.visitNode(statement, visit));
        }
        if (ts.isVariableStatement(node)) {
          const declarations = node.declarationList.declarations.filter(declaration => {
            const declared = text(declaration.name);
            return (
              !/^justDo(?:GatewayResolver|GatewayLifetime|PluginExecution)\d*$/.test(declared) &&
              !registryImports.includes(declaration)
            );
          });
          if (!declarations.length) return undefined;
          if (declarations.length !== node.declarationList.declarations.length)
            return ts.factory.updateVariableStatement(
              node,
              node.modifiers,
              ts.factory.updateVariableDeclarationList(
                node.declarationList,
                declarations.map(declaration => ts.visitNode(declaration, visit)),
              ),
            );
        }
        if (
          ts.isExpressionStatement(node) &&
          ((name === 'createSubagentRegistryListener' &&
            directCall(node.expression, 'justDoObservePluginLifecycle')) ||
            (name === 'prepareEmbeddedRunRuntime' && directCall(node.expression, 'justDoRequireManagedHarness')) ||
            (name === 'assembleOpenClawCodingTools' &&
              (directCall(node.expression, 'justDoRegisterManagedToolCleanup') ||
                (ts.isBinaryExpression(node.expression) &&
                  contains(node.expression, 'justDoRegisterManagedToolCleanup')))))
        )
          return undefined;
        if (
          name === 'getCodeModeExecBeforeHookMetadata' &&
          ts.isIfStatement(node) &&
          contains(node, 'code_mode_wait')
        )
          return undefined;
        if (
          name === 'createGatewaySubagentRuntime' &&
          ts.isIfStatement(node) &&
          (contains(node, 'Invalid plugin run timeoutSeconds.') ||
            contains(node, 'Invalid plugin managedToolsLifetime.'))
        )
          return undefined;
        if (ts.isObjectLiteralExpression(node)) {
          const properties = node.properties.filter(property => {
            const key = property.name?.getText(sf);
            if (
              [
                'createGatewaySubagentRuntime',
                'createUnavailableSubagentRuntime',
                'createDeferredGatewaySubagentRuntime',
                'createPluginRuntimeResolver',
              ].includes(name) &&
              ['describeRun', 'cancelRun'].includes(key)
            )
              return false;
            if (
              name === 'createSubagentRegistrationRecord' &&
              contains(property, '.justDoPluginExecution')
            )
              return false;
            if (name === 'registerPluginSubagentRunFromGateway' && key === 'justDoPluginExecution')
              return false;
            if (
              ['createSyntheticPluginRuntimeClient', 'resolveInProcessGatewayDispatch'].includes(
                name,
              ) &&
              (key === 'justDoManagedToolsLifetime' ||
                (ts.isSpreadAssignment(property) &&
                  contains(property, 'justDoManagedToolsLifetime')))
            )
              return false;
            if (
              name === 'createGatewaySubagentRuntime' &&
              ts.isSpreadAssignment(property) &&
              (contains(property, '.timeoutSeconds') ||
                contains(property, 'justDoManagedToolsLifetime'))
            )
              return false;
            return true;
          });
          if (properties.length !== node.properties.length)
            return ts.factory.updateObjectLiteralExpression(
              node,
              properties.map(property => ts.visitNode(property, visit)),
            );
        }
        if (name === 'registerPluginSubagentRunFromGateway') {
          if (
            ts.isCallExpression(node) &&
            node.arguments.length === 1 &&
            ts.isArrowFunction(unwrapped(node.expression)) &&
            contains(unwrapped(node.expression).body, 'justDoCreatePluginExecution')
          )
            return ts.visitNode(node.arguments[0], visit);
          if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.CommaToken &&
            ts.isBinaryExpression(node.right) &&
            node.right.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            /^justDoPluginExecution\d*$/.test(text(node.right.left))
          )
            return ts.visitNode(node.left, visit);
          if (ts.isConditionalExpression(node) && contains(node.condition, 'justDoPluginExecution'))
            return ts.visitNode(node.whenFalse, visit);
        }
        if (name === 'planCleanupBookkeeping' && ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
            contains(node.left, 'canRetainManagedExecutionReceipt'))
          return ts.visitNode(unwrapped(node.right), visit);
        if (name === 'createOpenClawCodingToolsInternalAsync' && ts.isReturnStatement(node) &&
            node.expression && directCall(node.expression, 'prepareManagedToolOptions')) {
          const [options, assertion, consume] = node.expression.arguments;
          const drive = consume?.body?.statements?.find(ts.isReturnStatement)?.expression;
          const assembly = drive?.arguments?.[0];
          if (!ts.isCallExpression(assembly) || !ts.isPropertyAccessExpression(assertion))
            throw new Error(`${file}: incomplete managed tool assembly wrapper`);
          const variable = '__nativeManagedAssembly';
          const restored = ts.createSourceFile('managed-tool.mjs',
            `const ${variable} = ${text(assembly.expression)}(${[text(options), ...assembly.arguments.slice(1).map(text)].join(', ')}); return ${text(drive.expression)}(${variable}, ${text(drive.arguments[1])});`,
            ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
          return [...restored.statements];
        }
        if (
          name === 'prepareAgentRunDispatch' &&
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.CommaToken &&
          ts.isConditionalExpression(unwrapped(node.left)) &&
          contains(unwrapped(node.left).whenTrue, 'justDoAssertManagedPlacement')
        )
          return ts.visitNode(node.right, visit);
        if (
          name === 'dispatchAgentRunFromGateway' &&
          ts.isArrowFunction(node) &&
          ts.isBlock(node.body) &&
          node.body.statements.some(
            statement =>
              ts.isIfStatement(statement) &&
              contains(statement.thenStatement, 'justDoAssertManagedPlacement'),
          ) &&
          node.body.statements.some(
            statement =>
              ts.isReturnStatement(statement) &&
              statement.expression &&
              contains(statement.expression, 'agentCommandFromGatewayIngress'),
          )
        ) {
          const returned = node.body.statements.filter(ts.isReturnStatement);
          if (returned.length !== 1 || !returned[0].expression)
            throw new Error(`${file}: partial managed dispatch admission`);
          return ts.factory.updateArrowFunction(
            node,
            undefined,
            node.typeParameters,
            node.parameters,
            node.type,
            node.equalsGreaterThanToken,
            ts.visitNode(returned[0].expression, visit),
          );
        }
        if (
          name === 'runAgentAttempt' &&
          ts.isCallExpression(node) &&
          node.arguments.length === 1 &&
          ts.isArrowFunction(unwrapped(node.expression)) &&
          ts.isBlock(unwrapped(node.expression).body) &&
          unwrapped(node.expression).body.statements.some(
            statement =>
              ts.isIfStatement(statement) &&
              contains(statement.thenStatement, 'justDoRequireManagedHarness'),
          )
        )
          return ts.visitNode(node.arguments[0], visit);
        if (ts.isCallExpression(node)) {
          if (
            isHelper(node.expression, 'justDoRequireManagedHarness') ||
            isHelper(node.expression, 'justDoValidateManagedExecPolicy')
          ) {
            if (node.arguments.length < 2)
              throw new Error(`${file}: partial managed execution wrapper`);
            return ts.visitNode(node.arguments[1], visit);
          }
          if (
            name === 'assembleOpenClawCodingTools' &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'map' &&
            contains(node, 'justDoManagedRunEnabled') && contains(node, 'pinExecToolTarget')
          )
            return ts.visitNode(unwrapped(node.expression.expression), visit);
        }
        if (ts.isIfStatement(node)) {
          const then = ts.visitNode(node.thenStatement, visit) ?? ts.factory.createEmptyStatement();
          const other =
            node.elseStatement &&
            (ts.visitNode(node.elseStatement, visit) ?? ts.factory.createEmptyStatement());
          return ts.factory.updateIfStatement(
            node,
            ts.visitNode(node.expression, visit),
            then,
            other,
          );
        }
        return ts.visitEachChild(node, visit, context);
      };
      return root => ts.visitNode(root, visit);
    },
  ]);
  try {
    const native = ts
      .createPrinter({ removeComments: true })
      .printFile(transformResult.transformed[0])
      .replace(/^async\s+/, '');
    const residual = new RegExp(
      `\\b(?:${names.join('|')}|justDoGatewayResolver|justDoGatewayLifetime|justDoPluginExecution|justDoManagedToolsLifetime|justDoCloseManagedRun)\\d*\\b`,
    );
    if (
      residual.test(native) ||
      (name === 'getCodeModeExecBeforeHookMetadata' && native.includes('code_mode_wait'))
    )
      throw new Error(
        `${file}: historical/partial ${name} execution seam could not be removed (${native.match(residual)?.[0] ?? 'code_mode_wait'})`,
      );
    const rebuilt = transformFunction(native.trim(), name, currentRegistry, normalizeCodeModeToolName);
    // New SDK methods have independent lexical scopes. A bundled local such as
    // context5 may also appear in the outer native function; compare each owned
    // method independently before comparing their surrounding native structure.
    const ownMethods = value => {
      const ast = ts.createSourceFile(
        'methods.mjs',
        'async ' + value,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      return nodes(
        ast,
        node =>
          (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
          ['describeRun', 'cancelRun'].includes(node.name?.getText(ast)),
      ).map(node => node.getText(ast));
    };
    let actualBody = body;
    let expectedBody = rebuilt;
    if (name === 'createGatewaySubagentRuntime') {
      const actual = ownMethods(body);
      const expected = ownMethods(rebuilt);
      if (
        actual.length !== 2 ||
        expected.length !== 2 ||
        actual.some(
          (method, index) =>
            canonicalHelper(`async function ownedMethod(){ return {${method}}; }`) !==
            canonicalHelper(`async function ownedMethod(){ return {${expected[index]}}; }`),
        )
      )
        throw new Error(`${file}: historical/partial owned SDK execution method`);
      for (let index = 0; index < 2; index++) {
        actualBody = actualBody.replace(actual[index], `ownedExecutionMethod${index}: undefined`);
        expectedBody = expectedBody.replace(
          expected[index],
          `ownedExecutionMethod${index}: undefined`,
        );
      }
    }
    const normalizeToolMetadata = value => toolMetadataAliases?.size
      ? value.replace(/\bcopyAgentToolMetadata\d+\b/g, alias =>
        toolMetadataAliases.has(alias) ? 'copyAgentToolMetadata' : alias)
      : value;
    if (canonicalHelper('async ' + normalizeToolMetadata(actualBody)) !==
        canonicalHelper('async ' + normalizeToolMetadata(expectedBody)))
      throw new Error(
        `${file}: historical/partial ${name} execution seam; rebuild pristine runtime`,
      );
  } finally {
    transformResult.dispose();
  }
}

function assertCallerProjection(source, file) {
  const pattern =
    /pluginId:\s*normalizeOptionalString\(([\w$]+)\.client\?\.internal\?\.pluginRuntimeOwnerId\)/g;
  for (const match of source.matchAll(pattern)) {
    let start = source.lastIndexOf('{', match.index);
    let end;
    while (start >= 0) {
      end = findMatchingDelimiter(source, start, '{', '}', file);
      if (end > match.index) break;
      start = source.lastIndexOf('{', start - 1);
    }
    if (start < 0) throw new Error(`${file}: native plugin registration object changed`);
    const sf = ts.createSourceFile(
      'projection.mjs',
      '(' + source.slice(start, end + 1) + ')',
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const expression = sf.statements[0]?.expression;
    const object = expression && ts.isParenthesizedExpression(expression) && expression.expression;
    if (!object || !ts.isObjectLiteralExpression(object))
      throw new Error(`${file}: native plugin registration object changed`);
    const fields = object.properties.filter(
      property => property.name?.getText(sf) === 'managedToolsLifetime',
    );
    if (
      fields.length !== 1 ||
      !ts.isPropertyAssignment(fields[0]) ||
      fields[0].initializer.getText(sf).replace(/\s+/g, '') !==
        `${match[1]}.client?.internal?.justDoManagedToolsLifetime`
    )
      throw new Error(`${file}: historical/partial plugin registration lifetime projection`);
  }
}

function assertStaticBindings(source, file, registryFile) {
  if (isGatewayBundlePath(file)) return;
  const declarations = [...source.matchAll(/import\s*\{[^}]*\}\s*from\s*["'][^"']+["']\s*;?/g)];
  const check = (names, module, aliases) => {
    const matching = declarations.filter(([declaration]) => declaration.includes(names[0]));
    if (matching.length !== 1)
      throw new Error(`${file}: historical/partial managed execution import`);
    const sf = ts.createSourceFile(
      'bindings.mjs',
      matching[0][0],
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const declaration = sf.statements[0];
    const bindings = declaration.importClause?.namedBindings;
    if (
      !ts.isImportDeclaration(declaration) ||
      !ts.isStringLiteral(declaration.moduleSpecifier) ||
      declaration.moduleSpecifier.text !== module ||
      !bindings ||
      !ts.isNamedImports(bindings) ||
      bindings.elements.length !== names.length ||
      bindings.elements.some(
        (element, index) =>
          (aliases
            ? element.propertyName?.text !== aliases[index]
            : Boolean(element.propertyName)) || element.name.text !== names[index],
      )
    )
      throw new Error(`${file}: historical/partial managed execution import binding`);
  };
  if (source.includes('function createSubagentRegistryListener(')) {
    check(['captureSessionEntryCurrentCheckAsyncInternal'], SESSION_CURRENT, ['t']);
    check(['composeSessionSourceAssertion'], SESSION_AUTHORITY, ['c']);
  }
  if (
    !source.includes('function createSubagentRegistryListener(') &&
    [
      'assembleOpenClawCodingTools',
      'prepareAgentRunDispatch',
      'runAgentAttempt',
      'resolveEmbeddedRunModelSetup',
    ].some(name => source.includes(functionSignature(name, source)))
  )
    check(
      [
        'justDoRegisterManagedToolCleanup',
        'justDoValidateManagedExecPolicy',
        'justDoManagedRunEnabled',
        'justDoAssertManagedPlacement',
        'justDoRequireManagedHarness',
        'prepareManagedToolOptions',
      ],
      './' + registryFile,
    );
  if (
    !source.includes('function createSubagentRegistryListener(') &&
    source.includes('function prepareAgentRunDispatch(')
  )
    check(['readAcpSessionMetaForEntryAsync'], ACP_META, ['r']);
}

function transform(source, file, registryFile) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const embedded = source.includes('function createSubagentRegistryListener(');
  const registry = embedded
    ? `Promise.resolve({ ${names.join(', ')} })`
    : `import("./${registryFile}")`;
  let value = source;
  if (
    source.includes('function reserveAgentTerminalEvent(') ||
    source.includes('function enrichAgentEvent(')
  )
    value = transformExecutionSettledPublication(value, file);
  if (embedded) {
    if (!value.includes('justDoPluginExecutionBindings')) {
      if (source.includes(CONTRACT) || source.includes('function justDoCreatePluginExecution('))
        throw new Error(`${file}: historical native execution helpers; rebuild pristine runtime`);
      value = value.replace(
        'function createSubagentRegistryListener(',
        `${helperSource}\nfunction createSubagentRegistryListener(`,
      );
      value = `import { createPluginOwnedExecutionRuntime } from "${nativeSupportImport(file, SUPPORT)}";\n${value}`;
      if (!isGatewayBundlePath(file))
        value =
          `import { t as captureSessionEntryCurrentCheckAsyncInternal } from "${SESSION_CURRENT}";\n` +
          `import { c as composeSessionSourceAssertion } from "${SESSION_AUTHORITY}";\n` +
          value;
    }
    assertSupportBinding(value, file);
    if (path.basename(file) === registryFile) {
      const exported = `export { ${names.join(', ')} };`;
      if (!value.includes(exported)) value += `\n${exported}\n`;
    }
  }
  const verifyCurrent =
    source.includes(CONTRACT) ||
    (isGatewayBundlePath(file) && source.includes('justDoPluginExecutionBindings'));
  let normalizeCodeModeToolName;
  const toolMetadataAliases = isGatewayBundlePath(file)
    ? bundledNativeAliases(source, TOOL_METADATA, 'o', 'copyAgentToolMetadata') : undefined;
  if (value.includes('function getCodeModeExecBeforeHookMetadata(')) {
    editFunction(value, 'isCodeModeExecTool', body => {
      normalizeCodeModeToolName = /\b(normalizeToolPolicyName\d*)\([\w$]+\.name\)\s*===\s*(["`])exec\2/.exec(body)?.[1];
      if (!normalizeCodeModeToolName) throw new Error(`${file}: native Code Mode tool identity changed`);
      return body;
    });
  }
  for (const name of signatures)
    if (value.includes(functionSignature(name, value)))
      value = editFunction(value, name, body => {
        if (verifyCurrent) {
          assertCurrentFunction(body, name, registry, registryFile, file, normalizeCodeModeToolName, toolMetadataAliases);
          return body;
        }
        return transformFunction(body, name, registry, normalizeCodeModeToolName);
      });
  // This admission call site remains outside the registration helper.
  const caller =
    /pluginId:\s*normalizeOptionalString\(([\w$]+)\.client\?\.internal\?\.pluginRuntimeOwnerId\),?/g;
  value = value.replace(caller, (match, p, offset, full) =>
    full
      .slice(offset + match.length)
      .trimStart()
      .startsWith('managedToolsLifetime:')
      ? match
      : `${match.endsWith(',') ? match : match + ','}managedToolsLifetime: ${p}.client?.internal?.justDoManagedToolsLifetime,`,
  );
  assertCallerProjection(value, file);
  if (
    !embedded &&
    [
      'assembleOpenClawCodingTools',
      'prepareAgentRunDispatch',
      'runAgentAttempt',
      'resolveEmbeddedRunModelSetup',
    ].some(name => value.includes(functionSignature(name, value))) &&
    !value.includes('import { justDoRegisterManagedToolCleanup,')
  )
    value = `import { justDoRegisterManagedToolCleanup, justDoValidateManagedExecPolicy, justDoManagedRunEnabled, justDoAssertManagedPlacement, justDoRequireManagedHarness, prepareManagedToolOptions } from "./${registryFile}";\n${value}`;
  if (
    !embedded &&
    value.includes('function prepareAgentRunDispatch(') &&
    !value.includes('import { r as readAcpSessionMetaForEntryAsync }')
  )
    value = `import { r as readAcpSessionMetaForEntryAsync } from "${ACP_META}";\n${value}`;
  assertStaticBindings(value, file, registryFile);
  if (source.includes(CONTRACT)) {
    if (source !== value) throw new Error(`${file}: partial patch; rebuild pristine runtime`);
    return source;
  }
  if (
    !isGatewayBundlePath(file) &&
    (source.includes('justDoPluginExecution') || source.includes('justDoManagedToolsLifetime'))
  )
    throw new Error(`${file}: historical/partial patch`);
  return value === source ? source : `// ${CONTRACT}\n${value}`;
}

function transformTypes(source, file) {
  if (!source.includes('type SubagentRunParams = {')) return source;
  const params = 'type SubagentRunParams = {';
  const fields =
    '\n  /** Native per-run budget, bounded by the configured native cap. */\n  timeoutSeconds?: number;\n  /** Join owned local tool cleanup before releasing this plugin run. */\n  managedToolsLifetime?: "run";';
  const method = '    waitForRun: (params: SubagentWaitParams) => Promise<AgentWaitResult>;';
  const methods =
    '\n    describeRun: (params: { runId: string }) => Promise<{ runId: string; sessionKey?: string; state: "unknown" | "accepted" | "running" | "settled"; executionSettled?: boolean; cleanupSettled?: boolean; executionStartedAt?: number; executionEndedAt?: number; acceptedAt?: number; epoch?: string; currentEpoch?: boolean; currentSession?: boolean; cancelled?: boolean; outcome?: "ok" | "error" | "cancelled" }>;\n    cancelRun: (params: { runId: string }) => Promise<{ accepted: true; runId: string; state: "unknown" | "accepted" | "running" | "settled"; executionSettled?: boolean; cleanupSettled?: boolean }>;';
  if (source.includes('managedToolsLifetime')) {
    if (!source.includes(params + fields) || !source.includes(method + methods))
      throw new Error(`${file}: historical/partial plugin execution declarations`);
    return source;
  }
  if (source.split(params).length !== 2 || source.split(method).length !== 2)
    throw new Error(`${file}: plugin execution declaration topology changed`);
  return source.replace(params, params + fields).replace(method, method + methods);
}

function assertNativeExportBindings(root) {
  for (const [file, local, exported] of [
    [SESSION_CURRENT, 'captureSessionEntryCurrentCheckAsyncInternal', 't'],
    [SESSION_AUTHORITY, 'composeSessionSourceAssertion', 'c'],
    [ACP_META, 'readAcpSessionMetaForEntryAsync', 'r'],
    [CODE_MODE_CONTROL_TOOLS, CODE_MODE_HOOK, 'i'],
    [TOOL_METADATA, 'copyAgentToolMetadata', 'o'],
  ]) {
    const owner = path.join(root, 'dist', file);
    const source = ts.createSourceFile(
      owner,
      fs.readFileSync(owner, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const bindings = source.statements.flatMap(statement =>
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.filter(element => element.name.text === exported)
        : [],
    );
    if (bindings.length !== 1 || (bindings[0].propertyName ?? bindings[0].name).text !== local)
      throw new Error(`${owner}: native execution ${local} export binding changed`);
  }
}

function bundledNativeAliases(bundle, file, exported, local) {
  const aliases = new Set();
  const specifier = new RegExp(`^\\s*${exported} as (${local}\\d*)\\s*$`);
  for (const [, bindings, module] of bundle.matchAll(/^import\s*\{([^{}\n]*)\}\s*from\s*["']([^"'\n]+)["']/gm)) {
    if (module !== `./dist/${file}`) continue;
    for (const binding of bindings.split(',')) {
      const match = specifier.exec(binding);
      if (match) aliases.add(match[1]);
    }
  }
  return aliases;
}

function processTargets(root, verify) {
  assertNativeExportBindings(root);
  const groups = [
    ...signatures,
    'reserveAgentTerminalEvent',
    'enrichAgentEvent',
  ].map(name => [
    ...new Set([
      ...findFilesContaining(root, functionSignature(name)),
      ...(name === 'assembleOpenClawCodingTools'
        ? findFilesContaining(root, 'function*assembleOpenClawCodingTools(')
        : []),
    ]),
  ]);
  const bundleFile = path.join(root, 'gateway-bundle.mjs');
  const expected = fs.existsSync(bundleFile) ? 2 : 1;
  const codeModeIndex = signatures.indexOf(CODE_MODE_HOOK);
  if (groups.some((group, index) => group.length !== (index === codeModeIndex ? 1 : expected)))
    throw new Error(
      `Plugin execution topology changed: ${groups.map(group => group.length)}, expected ${expected}`,
    );
  if (path.resolve(groups[codeModeIndex][0]) !== path.resolve(root, 'dist', CODE_MODE_CONTROL_TOOLS))
    throw new Error('Native Code Mode hook owner changed');
  if (expected === 2) {
    const bundle = fs.readFileSync(bundleFile, 'utf8');
    if (!bundledNativeAliases(bundle, CODE_MODE_CONTROL_TOOLS, 'i', CODE_MODE_HOOK).size)
      throw new Error('Gateway bundle must use the native Code Mode hook owner');
  }
  const registryFile = groups[1].find(
    file =>
      path.resolve(path.dirname(file)) === path.resolve(root, 'dist') &&
      !file.endsWith('package-update-activation-recovery.mjs'),
  );
  if (!registryFile) throw new Error('Native plugin execution registry module missing');
  // Validate all transforms before writing any target.
  const changes = [...new Set(groups.flat())].map(file => {
    const content = fs.readFileSync(file, 'utf8');
    const next = transform(content, file, path.basename(registryFile));
    if (verify && next !== content) throw new Error(`Plugin execution patch missing: ${file}`);
    return { file, content, next };
  });
  const states = changes.map(({ content, next }) => content === next);
  const declarations = [];
  const pending = [path.join(root, 'dist')];
  while (pending.length)
    for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
        const content = fs.readFileSync(file, 'utf8');
        if (
          content.includes('type SubagentRunParams = {') ||
          content.includes('type PluginHookToolKind = "code_mode_exec"')
        ) {
          let next = transformTypes(content, file);
          if (content.includes('type SubagentRunParams = {'))
            states.push(content.includes('managedToolsLifetime'));
          if (content.includes('type PluginHookToolKind = "code_mode_exec"')) {
            const kind = content.match(/type PluginHookToolKind = ([^;]+);/)?.[1];
            if (!['"code_mode_exec"', '"code_mode_exec" | "code_mode_wait"'].includes(kind))
              throw new Error(`${file}: historical/partial plugin tool kind declarations`);
            states.push(kind === '"code_mode_exec" | "code_mode_wait"');
          }
          if (next.includes('type PluginHookToolKind = "code_mode_exec";'))
            next = next.replace(
              'type PluginHookToolKind = "code_mode_exec";',
              'type PluginHookToolKind = "code_mode_exec" | "code_mode_wait";',
            );
          if (verify && next !== content)
            throw new Error(`Plugin execution declarations missing: ${file}`);
          declarations.push({ file, content, next });
        }
      }
    }
  if (declarations.filter(item => item.content.includes('type SubagentRunParams = {')).length !== 1)
    throw new Error(`Plugin execution declaration copies changed: ${declarations.length}`);
  changes.push(...declarations);
  const support = path.join(root, 'dist', 'native-support', SUPPORT);
  states.push(fs.existsSync(support));
  if (states.some(Boolean) && states.some(current => !current))
    throw new Error(
      'Mixed pristine and patched plugin execution capability, SDK or support; rebuild pristine runtime',
    );
  // A current support file is part of the same capability, never a repairable
  // sidecar. Validate it before any source, declaration or support write.
  if (fs.existsSync(support))
    nativeSupportModule(
      root,
      SUPPORT,
      SUPPORT_PATH,
      true,
    );
  nativeSupportModule(
    root,
    SUPPORT,
    SUPPORT_PATH,
    verify,
  );
  return changes.flatMap(({ file, content, next }) =>
    !verify && writeIfChanged(file, content, next) ? [file] : [],
  );
}
module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: {
    transform,
    transformFunction,
    transformTypes,
    editFunction,
    assertCurrentFunction,
    canonicalHelper,
    helpers,
    testingHelperSource: createPluginOwnedExecutionRuntime.toString() + '\n' + helperSource,
    CONTRACT,
    signatures,
  },
};
