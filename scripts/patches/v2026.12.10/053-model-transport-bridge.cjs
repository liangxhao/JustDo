'use strict';

// Capability: connect the required extension's request and response policies to native model calls.
// Target: pristine openclaw@2026.12.10 lacks the required pre-encoding metadata and raw response hooks.
// Scope: prepared calls, compaction, Exec review, watchdog activity and the guarded generation transport.
// Safety: selects the bundled registration and preserves native authority, cancellation and request bytes.
// Remove when: native generation exposes equivalent metadata, call and raw response hooks.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { assertCurrentPatchContract, nativeSupportImport, nativeSupportModule, writeIfChanged } = require('./_patch-utils.js');
const { functionRange, parse, collect, one, prepend } = require('./prepared-read-patch-shapes.js');
const { MODEL_REQUEST_METADATA_TARGETS, WARM_COMPACTION } = require('./model-request-metadata-bindings.js');

const SUPPORT = 'model-transport-bridge.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const CONTRACT = 'RUNTIME_MODEL_TRANSPORT_BRIDGE_V2026_12_10';
const REGISTRY_IMPORT = 'import { i as getPluginRegistryForContext } from "./gateway-request-scope-Dg33VJLX.mjs";\n';
const GATEWAY_CONTEXT_IMPORT = 'import { r as getInProcessGatewayRequestContext } from "./gateway-request-scope-Dg33VJLX.mjs";\n';
const LOGGER_IMPORT = 'import { t as createSubsystemLogger } from "./subsystem-BFBHltLH.mjs";\n';

const TARGETS = {
  'dist/ai-transport-runtime-host-C1j1lOo0.mjs': {
    owner: 'configureAiTransportRuntimeHost',
    uses: ['requiresManagedModelTransport'],
    edits: [[
      'configureAiTransportHost({...t,plugin:',
      `configureAiTransportHost({...t,
        requiresManagedTransport: (model, kind) =>
          requiresManagedModelTransport(model.api) ||
          (t.requiresManagedTransport?.(model, kind) ?? false),
        plugin:`,
    ]],
  },
  'dist/memory-prompt-prepare-jgg3WmcP.mjs': {
    owner: 'wrapStreamFnWithDiagnosticModelCallEvents',
    uses: ['withModelTransportCall'],
    imports: REGISTRY_IMPORT + LOGGER_IMPORT +
      'import { s as emitAgentEventForRunContext } from "./agent-events-DUnwsgE2.mjs";\n' +
      'import { l as getAgentRunContext } from "./agent-run-registry-DUtjDLEK.mjs";\n' +
      'const modelTransportLog = createSubsystemLogger("llm/model-transport");\n',
    edits: [[
      'const n=createModelPromptStats();return(r,i,a)=>',
      'const n=createModelPromptStats();const requestContext = t;return(r,i,a)=>',
    ], [
      'const t=s.runInTransportContext(()=>e(r,i,s.propagatedOptions));',
      `const progressOwner = requestContext.sessionKey ? getAgentRunContext(requestContext.runId) : void 0;
      const t = s.runInTransportContext(() => withModelTransportCall(getPluginRegistryForContext(), {
        config: requestContext.config,
        signal: s.propagatedOptions.signal,
        eligible: () => !s.observer.state.terminalEventEmitted && s.observer.state.providerAcceptanceKind === void 0,
        recordDiagnostic: (event) => {
          modelTransportLog.info("[model-request-retry] " + JSON.stringify({ runId: requestContext.runId,
            callId: s.eventBase.callId, provider: requestContext.provider, model: requestContext.model, ...event }));
        },
        refreshProgress: () => requestContext.onOutputDelta?.(),
        publishProgress: (data) => {
          if (progressOwner && progressOwner.sessionKey === requestContext.sessionKey &&
            (!requestContext.sessionId || !progressOwner.sessionId || progressOwner.sessionId === requestContext.sessionId)) {
            emitAgentEventForRunContext({ runId: requestContext.runId, sessionKey: requestContext.sessionKey,
              stream: "run_status", data }, progressOwner);
          }
        }
      }, () => e(r,i,s.propagatedOptions)));`,
    ]],
  },
  'dist/attempt-BZi8em0O.mjs': {
    additional: [WARM_COMPACTION],
    owner: 'streamWithIdleTimeout',
    uses: ['bindModelTransportActivity'],
    imports: 'import { notifyLlmRequestActivity } from "@openclaw/ai/internal/runtime";\n',
    edits: [[
      'const f=clampTimeoutMs(getFirstStreamEventTimeoutMs(c)??t);',
      'const f=clampTimeoutMs(getFirstStreamEventTimeoutMs(c)??t);\n' +
        'bindModelTransportActivity(progress => notifyLlmRequestActivity(d.signal, progress));',
    ]],
  },
  'dist/ai-transport-host-DlJkxJkE.mjs': {
    owner: 'buildGuardedModelFetch',
    uses: ['dispatchModelTransport'],
    edits: [
      ['return async(t,c)=>{', 'const dispatchModelFetch = async (t,c,inspectResponse) => {'],
      [
        'T=buildManagedResponse(T,S.release,S.refreshTimeout,u,S.signal);',
        'T=buildManagedResponse(T,S.release,S.refreshTimeout,u,S.signal);\n' +
          'if (inspectResponse) T = await inspectResponse(T);',
      ],
      [
        'onSseComment:n?.onSseComment})}}',
        'onSseComment:n?.onSseComment})};\n' +
          'return (input, init) => dispatchModelTransport(e, input, init, dispatchModelFetch);\n}',
      ],
    ],
  },
  'dist/host-prepared-isolated-completion-BXGtyC8j.mjs': {
    owner: 'runHostPreparedIsolatedCompletion',
    uses: ['withModelTransportCall'],
    imports: REGISTRY_IMPORT + GATEWAY_CONTEXT_IMPORT + LOGGER_IMPORT +
      'const isolatedModelRetryLog = createSubsystemLogger("llm/isolated-completion");\n',
    edits: [[
      'const t=await completeWithPreparedSimpleCompletionModel({',
      `const t = await withModelTransportCall(getPluginRegistryForContext(), {
        config: e.config,
        readAdmittingGatewayRegistry: () => getInProcessGatewayRequestContext()?.getGatewayMethodRegistry?.()?.pluginRegistry,
        signal: n, assertCurrent: e.assertCurrent,
        recordDiagnostic: (event) => {
          const model = e.authorization.model;
          isolatedModelRetryLog.info("[model-request-retry] " + JSON.stringify({ operation: "isolated_completion",
            provider: model.provider, model: model.id, ...event }));
        }
      }, () => completeWithPreparedSimpleCompletionModel({`,
    ], [
      'signal:n}});e.onResult?.({assistant:t});',
      'signal:n}}));e.onResult?.({assistant:t});',
    ]],
  },
  ...MODEL_REQUEST_METADATA_TARGETS,
};

function transform(source, file, target) {
  const seams = [target, ...(target.additional ?? [])];
  const uses = seams.flatMap(seam => seam.uses);
  const imports = `${target.imports ?? ''}import { ${uses.join(', ')} } from "${nativeSupportImport(file, SUPPORT)}";`;

  assertCurrentPatchContract(source, CONTRACT, file, false);
  const current = source.includes(CONTRACT);
  let updated = source;
  // 003 also uses the shared module. Reject duplicate bindings before editing either owner.
  if (!current && ((target.imports && source.includes(target.imports)) || uses.some(name => source.includes(name))))
    throw new Error(`${file}: partial model transport bridge`);
  if (current && !source.includes(imports)) throw new Error(`${file}: incomplete model transport imports`);
  for (const { owner, edits, omit = [], verifyBody, range: locate = functionRange } of seams) {
    const range = locate(updated, owner);
    if (current) {
      if (edits.some(([, patched]) => range.text.split(patched).length !== 2) ||
          omit.some(fragment => source.includes(fragment)))
        throw new Error(`${file}: incomplete model transport bridge`);
      verifyBody?.(range.text);
      continue;
    }
    let next = range.text;
    for (const [original, patched] of edits) {
      if (next.split(original).length !== 2) throw new Error(`${file}: model transport boundary changed (${owner})`);
      next = next.replace(original, patched);
    }
    updated = updated.slice(0, range.start) + next + updated.slice(range.end);
    for (const fragment of omit) {
      if (updated.split(fragment).length !== 2) throw new Error(`${file}: obsolete model transport binding changed (${owner})`);
      updated = updated.replace(fragment, '');
    }
  }
  return current ? source : prepend(updated, `// ${CONTRACT}\n${imports}\n`);
}

function transportStorageBinding(source, helper, method) {
  const storage = one([...functionRange(source, helper).text.matchAll(new RegExp(`\\b([$\\w]+)\\.${method}\\(`, 'g'))],
    `${helper} async storage`)[1];
  const literalStorage = storage.replaceAll('$', '\\$');
  const declarations = [...source.matchAll(new RegExp(`^[ \\t]*(?:const|var|let) [^;\\r\\n]*\\b${literalStorage}\\b[^;\\r\\n]*;`, 'gm'))];
  const declaration = one(declarations.flatMap(([line]) => {
    const ast = parse(line);
    return collect(ast, node => ts.isVariableDeclaration(node) && node.name.getText(ast) === storage)
      .map(node => node.initializer?.getText(ast));
  }), `${helper} storage declaration`);
  const inline = declaration === undefined ? undefined :
    one([...declaration.matchAll(/^new ([$\w]+)\(\)$/g)], `${helper} inline storage initialization`)[1];
  const assignments = [...source.matchAll(new RegExp(`^[ \\t]*${literalStorage} = new ([$\\w]+)\\(\\);\\r?$`, 'gm'))];
  const constructor = one([inline, ...assignments.map(([, binding]) => binding)].filter(Boolean),
    `${helper} storage initialization`);
  // esbuild can hoist the declaration at a lazy native module boundary.
  if (!inline) {
    const bootstrap = one([...source.matchAll(/\b(?:const|var|let) [$\w]+ = __esm\(\{\r?\n[ \t]*["'][^"'\r\n]*\/native-support\/model-transport-bridge\.mjs["']\(\) \{([\s\S]*?)\r?\n[ \t]*\}\r?\n\}\);/g)],
      'bundled model transport module initialization')[1];
    if (!bootstrap.includes(assignments[0][0].trim())) throw new Error('Bundled model transport storage initialized outside its module');
  }
  const imports = [...source.matchAll(/^import\s*\{([^}\r\n]+)\}\s*from ["']node:async_hooks["'];\r?$/gm)];
  const bindings = imports.flatMap(([, specifiers]) => specifiers.split(',').map(specifier => specifier.trim()));
  one(bindings.filter(specifier => specifier === `AsyncLocalStorage as ${constructor}` ||
    constructor === 'AsyncLocalStorage' && specifier === 'AsyncLocalStorage'), 'model transport async storage import');
  return { storage, constructor };
}

function transportScopeBindings(source) {
  const calls = transportStorageBinding(source, 'dispatchModelTransport', 'getStore');
  const metadata = transportStorageBinding(source, 'markModelCompactionStream', 'run');
  if (calls.storage === metadata.storage || calls.constructor !== metadata.constructor)
    throw new Error('Model transport requires distinct native call and metadata scopes');
  return { ...calls, metadataStorage: metadata.storage };
}

function canonicalTransportHelper(source, name, { storage, metadataStorage, constructor }) {
  const range = functionRange(source, name);
  const prefix = source.slice(range.start - 6, range.start) === 'async ' ? 'async ' : '';
  return canonicalHelper(prefix + range.text
    .replaceAll(`${storage}.`, 'modelTransportCalls.')
    .replaceAll(`${metadataStorage}.`, 'modelRequestMetadataScope.')
    .replaceAll(`${constructor}.snapshot()`, 'ModelTransportAsyncScope.snapshot()'));
}

function verifyBundleTransport(bundle) {
  const transportName = one([...bundle.matchAll(/\bbuildModelFetch: (buildGuardedModelFetch(?:\$?\d+)?)\b/g)],
    'model transport host registration')[1];
  const transport = parse(functionRange(bundle, transportName).text);
  const owner = transport.statements[0];
  const returned = owner.body.statements.at(-1);
  const wrapper = returned.expression;
  const call = wrapper?.body;
  if (!ts.isReturnStatement(returned) || !wrapper || !ts.isArrowFunction(wrapper) ||
      wrapper.parameters.length !== 2 || !call || !ts.isCallExpression(call) ||
      call.expression.getText(transport) !== 'dispatchModelTransport' || call.arguments.length !== 4 ||
      call.arguments[0].getText(transport) !== owner.parameters[0].name.getText(transport) ||
      wrapper.parameters.some((param, index) => param.name.getText(transport) !== call.arguments[index + 1].getText(transport))) {
    throw new Error('Bundled model transport no longer wraps the original guarded request');
  }
  const dispatch = one(collect(owner.body, node => ts.isVariableDeclaration(node) &&
    node.name.getText(transport) === call.arguments[3].getText(transport)), 'bundled model transport dispatch').initializer;
  if (!dispatch || !ts.isArrowFunction(dispatch) || dispatch.parameters.length !== 3) {
    throw new Error('Bundled model transport lost the original dispatch');
  }
  const inspect = dispatch.parameters[2].name.getText(transport);
  const inspection = one(collect(dispatch.body, node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isAwaitExpression(node.right) &&
    ts.isCallExpression(node.right.expression) && node.right.expression.expression.getText(transport) === inspect &&
    node.right.expression.arguments.length === 1 && node.left.getText(transport) === node.right.expression.arguments[0].getText(transport)),
    'bundled model response inspection');
  const managed = one(collect(dispatch.body, node => ts.isCallExpression(node) &&
    /^buildManagedResponse(?:\$?\d+)?$/.test(node.expression.getText(transport))), 'bundled managed response');
  const sdk = one(collect(dispatch.body, node => ts.isCallExpression(node) &&
    /^prepareOpenAISdkSseResponse(?:\$?\d+)?$/.test(node.expression.getText(transport))), 'bundled SSE adapter');
  if (inspection.pos <= managed.pos || inspection.pos >= sdk.pos ||
      sdk.arguments[0].getText(transport) !== inspection.left.getText(transport)) {
    throw new Error('Bundled model response inspection moved off the guarded response path');
  }
  return transportName;
}

function verifyBundle(bundle) {
  const source = fs.readFileSync(SUPPORT_SOURCE, 'utf8');
  const sourceBindings = transportScopeBindings(source);
  const bundleBindings = transportScopeBindings(bundle);
  for (const name of ['readModelTransportRegistration', 'withModelTransportCall', 'bindModelTransportActivity',
    'requiresManagedModelTransport', 'dispatchModelTransport', 'readModelMetadataSession', 'markModelCompactionStream',
    'withModelRequestMetadata', 'wrapModelRequestMetadataStream']) {
    if (canonicalTransportHelper(source, name, sourceBindings) !== canonicalTransportHelper(bundle, name, bundleBindings)) {
      throw new Error(`Bundled model transport helper changed: ${name}`);
    }
  }
  const guardedFetchName = verifyBundleTransport(bundle);
  for (const { owner, uses, range = functionRange, useCounts = {}, verifyBody } of Object.values(TARGETS).flatMap(target => [target, ...(target.additional ?? [])])) {
    const body = range(bundle, owner === 'buildGuardedModelFetch' ? guardedFetchName : owner).text;
    for (const name of uses) {
      if (body.split(`${name}(`).length - 1 !== (useCounts[name] ?? 1))
        throw new Error(`Bundled model transport seam changed: ${owner}`);
    }
    verifyBody?.(body);
  }
}

function processTargets(root, verify) {
  const supportDir = path.join(root, 'dist/native-support');
  const targets = Object.entries(TARGETS).map(([relative, target]) => {
    const file = path.join(root, relative);
    const source = fs.readFileSync(file, 'utf8');
    return { file, source, next: transform(source, file, target) };
  });
  const current = targets.every(({ source, next }) => source === next);
  if (targets.some(({ source, next }) => (source === next) !== current) ||
      fs.existsSync(path.join(supportDir, SUPPORT)) !== current) {
    throw new Error('Mixed model transport capability; rebuild pristine runtime');
  }
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) verifyBundle(fs.readFileSync(bundle, 'utf8'));
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, verify || current);
  return verify ? [] : targets.flatMap(({ file, source, next }) =>
    writeIfChanged(file, source, next) ? [path.relative(root, file)] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
