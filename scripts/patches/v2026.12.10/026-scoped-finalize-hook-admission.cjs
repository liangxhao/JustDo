'use strict';

// Capability: stream ordinary runs while retaining owned final-answer revision gates.
// Target: pristine openclaw@2026.12.10 hook registration, attempt preparation and prompt admission.
// Scope: explicitly scoped before_agent_finalize hooks in the built-in local harness.
// Safety: freeze exact registrations after prompt preparation; unknown/unlocked paths remain protected.
// Remove when: native finalize hooks support per-attempt admission shared by streaming and dispatch.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const ts = require('typescript');
const { createFinalizeHookAdmission } = require('./finalize-hook-admission.js');
const {
  canonicalHelper, nodes: collect, oneNativeNode: one, parseNativeSource: parse,
  extractNativeFunction, editNativeSource, verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');
const {
  assertCurrentPatchContract,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');
const CONTRACT = 'RUNTIME_SCOPED_FINALIZE_ADMISSION_V2026_12_10';
const HELPER = 'createFinalizeHookAdmission';
const REGISTRAR = /\bconst registerTypedHook\s*=/u;
const REGISTRAR_OWNER = 'createPluginRegistrars';
const signatures = [
  'createHookRunner', 'prepareStream', 'runEmbeddedAttemptPromptPhase',
  'subscribeEmbeddedAgentSession',
];
function same(actual, expected, label) {
  if (
    canonicalHelper(`function seam(){${actual}}`) !==
    canonicalHelper(`function seam(){${expected}}`)
  )
    throw new Error(`${label}: historical or partial finalization admission`);
}
function functionRange(source, name, ownerStart) {
  if (name === 'subscribeEmbeddedAgentSession' || name === REGISTRAR_OWNER) {
    const start = ownerStart ?? one(
      [...source.matchAll(/\bfunction subscribeEmbeddedAgentSession\(/gu)],
      name,
    ).index;
    // Parse the complete native owner, including any regex and interpolation.
    const node = acorn.parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
    if (node.type !== 'FunctionExpression' || node.id?.name !== name)
      throw new Error(`Native ${name} declaration changed`);
    return { start, end: node.end, text: source.slice(start, node.end) };
  }
  const part = extractNativeFunction(source, name, findMatchingDelimiter);
  if (!part) throw new Error(`${name}: native declaration changed`);
  return { ...part, text: part.body };
}
function editFunction(source, name, edit, ownerStart) {
  const range = functionRange(source, name, ownerStart);
  const next = edit(range.text);
  return next === range.text ? source : editNativeSource(source, [{ ...range, text: next }]);
}
function transformFunction(body, name) {
  // Restore async for parsing await/comma expressions in the prompt handler.
  const prefix = name === 'runEmbeddedAttemptPromptPhase' ? 'async ' : '';
  const ast = parse(prefix + body);
  const fn = ast.statements[0];
  const text = node => node.getText(ast);
  const offset = prefix.length;
  const edits = [];
  const add = (at, value) => edits.push({ start: at - offset, end: at - offset, value });
  const replace = (node, value) =>
    edits.push({ start: node.getStart(ast) - offset, end: node.end - offset, value });
  const property = (object, key) => object.properties.find(p => p.name?.getText(ast) === key);
  const addProperty = (object, value) => add(object.properties.pos, value + ',');
  const assertProperty = (object, key, expected) => {
    const current = property(object, key);
    if (current) same(`return {${text(current)}};`, `return {${expected}};`, name + '/' + key);
    else addProperty(object, expected);
  };
  const boundName = key => {
    const bindings = collect(
      fn,
      n => ts.isBindingElement(n) && (n.propertyName?.getText(ast) ?? n.name.getText(ast)) === key,
    );
    return text(one(bindings, name + '/' + key).name);
  };
  if (name === 'createHookRunner') {
    const registry = text(fn.parameters[0].name);
    const run = one(
      collect(
        fn,
        n => ts.isFunctionDeclaration(n) && /^runModifyingHook\d*$/.test(n.name?.text ?? ''),
      ),
      name + '/native dispatch',
    );
    const output = one(
      fn.body.statements.filter(ts.isReturnStatement),
      name + '/return',
    ).expression;
    if (!ts.isObjectLiteralExpression(output)) throw new Error('Hook runner return changed');
    const original = property(output, 'runBeforeAgentFinalize');
    if (!original) throw new Error('Native finalization hook missing');
    const invoke = one(
      collect(original, ts.isCallExpression).filter(n => text(n.expression) === text(run.name)),
      name + '/finalization dispatch',
    );
    if (invoke.arguments.length !== 4) throw new Error('Native hook dispatch arguments changed');
    const event = invoke.arguments[1];
    if (!ts.isCallExpression(event) || event.arguments.length !== 2)
      throw new Error('Native run identity binding changed');
    const merge = property(invoke.arguments[3], 'mergeResults');
    if (!merge) throw new Error('Native finalization merge missing');
    const mergeName = ts.isShorthandPropertyAssignment(merge)
      ? text(merge.name)
      : text(merge.initializer);
    assertProperty(
      output,
      'createBeforeAgentFinalizeAdmission',
      `createBeforeAgentFinalizeAdmission: () => ${HELPER}(${registry}, (event, context, selected) => ${text(run.name)}("before_agent_finalize", ${text(event.expression)}(event, context), context, {mergeResults:${mergeName}, includeRegistration: registration => selected === undefined || (selected.has(registration) && selected.get(registration) === registration.handler)}))`,
    );
  } else if (name === 'prepareStream') {
    const hookRunner = boundName('hookRunner');
    const should = one(
      collect(
        fn,
        n => ts.isVariableDeclaration(n) && n.initializer &&
          collect(n.initializer, node => ts.isCallExpression(node) &&
            text(node.expression) === hookRunner + '?.hasHooks' &&
            node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) &&
            node.arguments[0].text === 'before_agent_finalize').length === 1,
      ),
      name + '/gate',
    );
    const expected = `const runFinalizeAdmission = ${hookRunner}?.createBeforeAgentFinalizeAdmission?.();`;
    const shouldName = text(should.name);
    const admission = collect(
      fn,
      n => ts.isVariableDeclaration(n) && n.name.getText(ast) === 'runFinalizeAdmission',
    );
    if (admission.length)
      same(`const ${text(one(admission, name + '/admission'))};`, expected, name);
    else add(should.parent.parent.end, expected);
    const call = one(
      collect(
        fn,
        n =>
          ts.isCallExpression(n) &&
          /^runAgentHarnessBeforeAgentFinalizeHook\d*$/.test(text(n.expression)),
      ),
      name + '/finalize',
    );
    const options = call.arguments[0];
    const runner = property(options, 'hookRunner');
    const replacement = `hookRunner: runFinalizeAdmission ? runFinalizeAdmission.runner(${hookRunner}) : ${hookRunner}`;
    if (ts.isShorthandPropertyAssignment(runner) ||
        (ts.isPropertyAssignment(runner) && text(runner.initializer) === hookRunner))
      replace(runner, replacement);
    else same(`return {${text(runner)}};`, `return {${replacement}};`, name + '/runner');
    const subscribe = one(
      collect(
        fn,
        n =>
          ts.isCallExpression(n) && /^subscribeEmbeddedAgentSession\d*$/.test(text(n.expression)),
      ),
      name + '/subscribe',
    );
    const optionsObject = subscribe.arguments[0];
    const deferred = property(optionsObject, 'deferTerminalDelivery');
    const completion = one(
      collect(fn, node => ts.isVariableDeclaration(node) && node.initializer &&
        ts.isCallExpression(node.initializer) && /^prepareAttemptCompletionCheck\d*$/u.test(text(node.initializer.expression))),
      name + '/native completion check',
    );
    const nativeCompletionDeferral = `${text(completion.name)}?.deferTerminalDelivery === true`;
    const getter =
      `get deferTerminalDelivery() { return ${shouldName} === true && (runFinalizeAdmission?.required ?? true) || ${nativeCompletionDeferral}; }`;
    if (ts.isGetAccessor(deferred))
      same(`return {${text(deferred)}};`, `return {${getter}};`, name + '/defer');
    else {
      same(
        `return {${text(deferred)}};`,
        `return {deferTerminalDelivery: ${shouldName} === true || ${nativeCompletionDeferral}};`,
        name + '/native defer',
      );
      replace(deferred, getter);
    }
    const delivery = property(optionsObject, 'onBeforeTerminalDelivery');
    const deliveryName = ts.isPropertyAssignment(delivery) ? text(delivery.initializer) : text(delivery.name);
    const callback = one(
      fn.body.statements.flatMap(statement => ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.filter(declaration => text(declaration.name) === deliveryName)
        : []),
      name + '/terminal callback',
    ).initializer;
    if (!ts.isConditionalExpression(callback) || !ts.isBinaryExpression(callback.condition) ||
        callback.condition.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
        text(callback.condition.left) !== shouldName || !ts.isIdentifier(callback.condition.right) ||
        !ts.isArrowFunction(callback.whenTrue) || !ts.isBlock(callback.whenTrue.body)) {
      throw new Error('Native terminal callback admission changed');
    }
    const completionCheck = text(callback.condition.right);
    const callbackBody = callback.whenTrue.body;
    const scopedGuard = `const scopedFinalizeRequired = ${shouldName} && (runFinalizeAdmission?.required ?? true); if (!scopedFinalizeRequired && !${completionCheck}) return;`;
    const firstStatement = callbackBody.statements[0];
    if (text(firstStatement).includes('scopedFinalizeRequired')) {
      same(text(firstStatement) + text(callbackBody.statements[1]), scopedGuard, name + '/callback admission');
    } else {
      add(firstStatement.getStart(ast), scopedGuard + '\n');
    }
    const finalizeConditions = collect(callbackBody, node => ts.isIfStatement(node) &&
      ts.isBinaryExpression(node.expression) &&
      node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      [shouldName, 'scopedFinalizeRequired'].includes(text(node.expression.left)));
    if (finalizeConditions.length !== 2 ||
        !finalizeConditions.some(node => collect(node.thenStatement, item => item === call).length === 1)) {
      throw new Error('Native finalize warning/dispatch changed');
    }
    for (const condition of finalizeConditions)
      if (text(condition.expression.left) === shouldName)
        replace(condition.expression.left, 'scopedFinalizeRequired');
    const output = one(
      fn.body.statements.filter(ts.isReturnStatement),
      name + '/return',
    ).expression;
    assertProperty(
      output,
      'lockBeforeAgentFinalize',
      'lockBeforeAgentFinalize: context => runFinalizeAdmission?.lock(context)',
    );
  } else if (name === 'subscribeEmbeddedAgentSession') {
    if (fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name))
      throw new Error('Native subscription input changed');
    const input = text(fn.parameters[0].name);
    const declarations = fn.body.statements.flatMap(statement => ts.isVariableStatement(statement)
      ? [...statement.declarationList.declarations]
      : []);
    const params = one(
      declarations.filter(node =>
        node.initializer && ts.isIdentifier(node.name) && text(node.initializer) === input),
      name + '/original input',
    );
    const paramsName = text(params.name);
    const callback = one(
      declarations.filter(node =>
        node.initializer && text(node.initializer) === paramsName + '.onAgentEvent'),
      name + '/event callback',
    );
    const callbackName = text(callback.name);
    const guard = one(
      fn.body.statements.filter(node => ts.isIfStatement(node) && text(node.expression) === callbackName),
      name + '/event wrapper',
    );
    const clone = one(
      collect(guard.thenStatement, node => ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        text(node.left) === paramsName && ts.isObjectLiteralExpression(node.right)),
      name + '/parameter clone',
    ).right;
    const spread = clone.properties[0];
    const wrappedCallback = clone.properties.at(-1);
    if (!ts.isSpreadAssignment(spread) || text(spread.expression) !== paramsName ||
        !ts.isPropertyAssignment(wrappedCallback) || text(wrappedCallback.name) !== 'onAgentEvent' ||
        !ts.isArrowFunction(wrappedCallback.initializer))
      throw new Error('Native subscription parameter clone changed');
    const getters = clone.properties.filter(node => node.name &&
      text(node.name) === 'deferTerminalDelivery');
    const readDelivery = `const readLiveDeliveryDeferral = () => ${input}.deferTerminalDelivery;`;
    const getter = 'get deferTerminalDelivery() { return readLiveDeliveryDeferral(); }';
    if (getters.length) {
      const current = one(getters, name + '/live delivery policy');
      if (clone.properties.length !== 3 || clone.properties[1] !== current ||
          !ts.isGetAccessor(current))
        throw new Error('Partial native subscription delivery policy');
      same(`return {${text(current)}};`, `return {${getter}};`, name + '/live delivery policy');
      const preceding = fn.body.statements[fn.body.statements.indexOf(guard) - 1];
      same(text(preceding), readDelivery, name + '/unshadowed delivery source');
    } else {
      if (clone.properties.length !== 2)
        throw new Error('Native subscription parameter clone changed');
      // The native spread runs before post-prompt admission is locked. Forward
      // the original policy so agent/message resets observe that same admission.
      add(guard.getStart(ast), readDelivery + '\n');
      add(wrappedCallback.getStart(ast), getter + ',\n');
    }
  } else {
    const runtime = boundName('preparedStreamRuntime');
    const assembly = one(
      collect(
        fn,
        n =>
          ts.isVariableDeclaration(n) &&
          n.initializer &&
          ts.isAwaitExpression(n.initializer) &&
          ts.isCallExpression(n.initializer.expression) &&
          /^prepareEmbeddedAttemptPromptAssembly\d*$/.test(
            text(n.initializer.expression.expression),
          ),
      ),
      name + '/post-prompt assembly',
    );
    const owner = text(assembly.name);
    const statementFor = node => {
      while (node && !ts.isStatement(node)) node = node.parent;
      return node;
    };
    const nativeGate = one(collect(fn, node => ts.isCallExpression(node) &&
      /^runBeforeAgentRunGate(?:\$?\d+)?$/.test(text(node.expression))), name + '/agent run gate');
    const block = assembly.parent.parent.parent;
    let gateStatement = nativeGate;
    while (gateStatement && gateStatement.parent !== block) gateStatement = gateStatement.parent;
    if (!gateStatement || !ts.isIfStatement(gateStatement))
      throw new Error('Native agent run gate moved outside the prepared prompt');
    const gateIndex = block.statements.indexOf(gateStatement);
    const lockStatement = block.statements[gateIndex - 1];
    const expected = `${runtime}.stream.lockBeforeAgentFinalize?.(${owner}.hookCtx)`;
    const existing = collect(
      fn,
      n =>
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'lockBeforeAgentFinalize',
    );
    const current = existing.length ? one(existing, name + '/lock') : undefined;
    const fence = current ? block.statements[gateIndex - 2] : lockStatement;
    if (!fence || !ts.isExpressionStatement(fence) || !ts.isCallExpression(fence.expression) ||
        text(fence.expression.expression) !== owner + '.assertHostActive') {
      throw new Error('Finalization lock moved outside the admitted post-prompt boundary');
    }
    if (current) {
      same(text(current) + ';', expected + ';', name + '/lock');
      if (statementFor(current) !== lockStatement)
        throw new Error('Finalization lock moved outside the admitted post-prompt boundary');
    } else {
      add(gateStatement.getStart(ast), expected + ';\n');
    }
  }
  let result = body;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  return result;
}
function locateRegistrationOwner(source) {
  const owners = [];
  let declarations = 0;
  let previous;
  for (const token of acorn.tokenizer(source, { ecmaVersion: 'latest', sourceType: 'module' })) {
    if (previous?.type.label === 'function' && token.type.label === 'name' &&
        token.value === REGISTRAR_OWNER) owners.push(previous.start);
    if (previous?.type.label === 'name' && previous.value === 'registerTypedHook' &&
        token.type.label === '=') declarations++;
    previous = token;
  }
  if (declarations !== 1) throw new Error('Typed hook registrar declaration count changed');
  return one(owners, REGISTRAR_OWNER);
}
function transformRegistration(source) {
  const ast = parse(source);
  const text = node => node.getText(ast);
  const registration = one(
    collect(ast, n => ts.isVariableDeclaration(n) && n.name.getText(ast) === 'registerTypedHook'),
    'typed hook registrar',
  );
  if (
    !ts.isArrowFunction(registration.initializer) ||
    registration.initializer.parameters.length !== 5
  )
    throw new Error('Native hook registrar parameters changed');
  const args = registration.initializer.parameters.map(p => text(p.name));
  const push = one(
    collect(
      registration.initializer,
      n =>
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        text(n.expression).endsWith('.typedHooks.push'),
    ),
    'typed hook publication',
  );
  const object = push.arguments[0];
  const expected = `...${args[1]} === "before_agent_finalize" && ${args[3]}?.appliesToAgentRun !== undefined ? {appliesToAgentRun:${args[3]}.appliesToAgentRun} : {}`;
  const current = object.properties.filter(
    p => ts.isSpreadAssignment(p) && text(p).includes('appliesToAgentRun'),
  );
  if (current.length) {
    same(
      `return {${text(one(current, 'finalization registrar'))}};`,
      `return {${expected}};`,
      'registrar',
    );
    return source;
  }
  return (
    source.slice(0, object.properties.pos) + expected + ',' + source.slice(object.properties.pos)
  );
}
function transform(source, file = '<runtime>') {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const current = source.includes(CONTRACT);
  const behavior =
    source.includes('runFinalizeAdmission') ||
    source.includes('appliesToAgentRun') ||
    source.includes('createBeforeAgentFinalizeAdmission');
  if (behavior && !current && !isGatewayBundlePath(file))
    throw new Error(`${file}: finalization admission marker missing`);
  let result = source;
  if (result.includes('function createHookRunner(')) {
    if (result.includes(`function ${HELPER}(`)) {
      try {
        verifyNativeSupportBindings(result, createFinalizeHookAdmission.toString(), findMatchingDelimiter);
      } catch {
        throw new Error(`${file}: finalization admission implementation changed`);
      }
    } else {
      if (current || result.includes('createBeforeAgentFinalizeAdmission'))
        throw new Error('Partial finalization admission helper');
      result = result.replace(
        'function createHookRunner(',
        '\n' + createFinalizeHookAdmission.toString() + '\nfunction createHookRunner(',
      );
    }
  }
  for (const name of signatures)
    if (result.includes(`function ${name}(`))
      result = editFunction(result, name, body => transformFunction(body, name));
  if (REGISTRAR.test(result)) {
    result = editFunction(result, REGISTRAR_OWNER, transformRegistration, locateRegistrationOwner(result));
  }
  if ((current || behavior) && result !== source)
    throw new Error(`${file}: partial finalization admission patch`);
  if (result === source && !current) {
    if (!isGatewayBundlePath(file))
      throw new Error(`${file}: finalization admission marker missing`);
    return source;
  }
  return current || isGatewayBundlePath(file) ? result : `// ${CONTRACT}\n` + result;
}
const ADMISSION_CONTEXT =
  'Readonly<Pick<PluginHookAgentContext, "agentId" | "runId" | "sessionId" | "sessionKey" | "workspaceDir">>';
const OPTION = ` & (K extends "before_agent_finalize" ? { /** Synchronous identity-only admission after prompt assembly and before agent-run hooks/model output. Only false excludes the hook, permanently for this attempt; later state changes are not re-evaluated. */ appliesToAgentRun?: (ctx: ${ADMISSION_CONTEXT}) => boolean } : { appliesToAgentRun?: never })`;
const REGISTRATION = `\n  appliesToAgentRun?: (ctx: ${ADMISSION_CONTEXT}) => boolean;`;
const ADMISSION_TYPE =
  '\n  createBeforeAgentFinalizeAdmission: () => { lock(ctx: PluginHookAgentContext): void; readonly required: boolean; runner(original: ReturnType<typeof createHookRunner>): ReturnType<typeof createHookRunner>; };';
function transformTypes(source, file) {
  const registrationAnchor =
    'type PluginHookRegistration<K extends PluginHookName = PluginHookName> = {';
  const optionsAnchor = 'type PluginHookRegistrationOptions<K extends PluginHookName> = {';
  const states = [];
  const edits = [];
  let hasRegistration = false;
  let hasOptions = false;
  if (source.includes(registrationAnchor)) {
    hasRegistration = true;
    const at = source.indexOf(registrationAnchor) + registrationAnchor.length;
    const runner = source.indexOf('declare function createHookRunner(');
    if (runner < 0) throw new Error('Native hook runner declarations changed');
    const paren = source.indexOf('(', runner);
    const end = findMatchingDelimiter(source, paren, '(', ')', file);
    const body = source.indexOf('{', end) + 1;
    const registrationCurrent = source.slice(at).startsWith(REGISTRATION);
    const runnerCurrent = source.slice(body).startsWith(ADMISSION_TYPE);
    if (registrationCurrent !== runnerCurrent)
      throw new Error('Partial hook runner admission declarations');
    states.push(registrationCurrent);
    if (!registrationCurrent) {
      edits.push({ at, text: REGISTRATION }, { at: body, text: ADMISSION_TYPE });
    }
  }
  if (source.includes(optionsAnchor)) {
    hasOptions = true;
    const start = source.indexOf(optionsAnchor) + optionsAnchor.length - 1;
    const end = findMatchingDelimiter(source, start, '{', '}', file) + 1;
    const optionsCurrent = source.slice(end).startsWith(OPTION);
    states.push(optionsCurrent);
    if (!optionsCurrent) edits.push({ at: end, text: OPTION });
  }
  if (hasRegistration && !hasOptions)
    throw new Error(`${file}: native hook registration options declaration missing`);
  if (path.basename(file) === 'channel-core-M5LAlanp.d.ts' && !hasRegistration)
    throw new Error(`${file}: native hook registration declaration missing`);
  if (states.length === 0) return source;
  if (states.some(Boolean) && !states.every(Boolean))
    throw new Error(`${file}: partial registration and options admission declarations`);
  if (states.every(Boolean)) {
    const expectedOptions = (hasRegistration ? 1 : 0) + (hasOptions ? 2 : 0);
    if (
      (source.match(/\bappliesToAgentRun\b/g) ?? []).length !== expectedOptions ||
      (source.match(/\bcreateBeforeAgentFinalizeAdmission\b/g) ?? []).length !==
        (hasRegistration ? 1 : 0)
    )
      throw new Error(`${file}: partial or duplicate admission declarations`);
    return source;
  }
  if (source.includes('appliesToAgentRun') || source.includes('createBeforeAgentFinalizeAdmission'))
    throw new Error(`${file}: historical or partial finalization admission types`);
  let next = source;
  for (const edit of edits.sort((left, right) => right.at - left.at))
    next = next.slice(0, edit.at) + edit.text + next.slice(edit.at);
  return next;
}
function processTargets(root, verify) {
  const anchors = [...signatures.map(name => `function ${name}(`), 'const registerTypedHook'];
  const expected = fs.existsSync(path.join(root, 'gateway-bundle.mjs')) ? 2 : 1;
  const groups = anchors.map(anchor => findFilesContaining(root, anchor));
  if (groups.some(files => files.length !== expected))
    throw new Error(`Finalization admission copies changed: ${groups.map(g => g.length)}`);
  const entries = [...new Set(groups.flat())].map(file => ({
    file,
    source: readRuntimeTextFile(file),
  }));
  const native = entries.filter(entry => !isGatewayBundlePath(entry.file));
  if (
    native.some(e => e.source.includes(CONTRACT)) &&
    native.some(e => !e.source.includes(CONTRACT))
  )
    throw new Error('Mixed pristine and patched finalization admission');
  const plans = entries.map(entry => ({ ...entry, next: transform(entry.source, entry.file) }));
  const types = [];
  const pending = [path.join(root, 'dist')];
  while (pending.length)
    for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
        const source = fs.readFileSync(file, 'utf8');
        if (
          source.includes('type PluginHookRegistrationOptions<K extends PluginHookName> = {') ||
          source.includes(
            'type PluginHookRegistration<K extends PluginHookName = PluginHookName> = {',
          )
        )
          types.push({ file, source, next: transformTypes(source, file) });
      }
    }
  if (types.length !== 1)
    throw new Error(`Finalization admission SDK copies ${types.length}, expected 1`);
  if (
    types.some(p => p.source.includes('appliesToAgentRun')) &&
    types.some(p => !p.source.includes('appliesToAgentRun'))
  )
    throw new Error('Mixed pristine and patched finalization admission declarations');
  if (
    native.some(p => p.source.includes(CONTRACT)) !==
    types.some(p => p.source.includes('appliesToAgentRun'))
  )
    throw new Error('Native and SDK finalization admission are partially applied');
  const bundle = plans.find(p => isGatewayBundlePath(p.file));
  if (bundle && native.every(p => p.source.includes(CONTRACT)) !== (bundle.source === bundle.next))
    throw new Error('Source and bundle finalization admission are partially applied');
  plans.push(...types);
  if (verify) {
    if (plans.some(p => p.source !== p.next))
      throw new Error('Scoped finalization admission is missing');
    return [];
  }
  return plans.flatMap(p =>
    writeIfChanged(p.file, p.source, p.next) ? [path.relative(root, p.file)] : [],
  );
}
module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { CONTRACT, transform, transformTypes, createFinalizeHookAdmission },
};
