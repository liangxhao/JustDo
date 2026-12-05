'use strict';

// Capability: connect the required extension's request and response policies to native model calls.
// Target: pristine openclaw@2026.10.7 lacks the required pre-encoding metadata and raw response hooks.
// Scope: prepared calls, compaction, Exec review, watchdog activity and the guarded generation transport.
// Safety: selects the bundled registration and preserves native authority, cancellation and request bytes.
// Remove when: native generation exposes equivalent metadata, call and raw response hooks.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { assertCurrentPatchContract, nativeSupportImport, nativeSupportModule, writeIfChanged } = require('./_patch-utils.js');
const { functionRange, parse, collect, one, prepend } = require('./prepared-read-patch-shapes.js');
const { MODEL_REQUEST_METADATA_TARGETS } = require('./model-request-metadata-bindings.js');

const SUPPORT = 'model-transport-bridge.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const CONTRACT = 'RUNTIME_MODEL_TRANSPORT_BRIDGE_V2026_10_7';
const REGISTRY_IMPORT = 'import { i as getPluginRegistryForContext } from "./gateway-request-scope-DV3FHtde.mjs";\n';

const TARGETS = {
  'dist/ai-transport-runtime-host-BMqXXSo0.mjs': {
    owner: 'configureAiTransportRuntimeHost',
    uses: ['requiresManagedModelTransport'],
    edits: [[
      'return Boolean(request?.proxy || request?.tls || getModelProviderLocalService(model));',
      'return Boolean(request?.proxy || request?.tls || getModelProviderLocalService(model) || requiresManagedModelTransport(model.api));',
    ]],
  },
  'dist/session-boundary-prompt-cache-key-CdxPBg2h.mjs': {
    owner: 'wrapStreamFnWithDiagnosticModelCallEvents',
    uses: ['withModelTransportCall'],
    imports: REGISTRY_IMPORT + 'import { s as emitAgentEventForRunContext } from "./agent-events-DwWyqfWg.mjs";\n' +
      'import { u as getAgentRunContext } from "./agent-run-registry-B2Kia58i.mjs";\n',
    edits: [[
      'const result = streamFn(model, streamContext, lifecycle.propagatedOptions);',
      `const progressOwner = ctx.sessionKey ? getAgentRunContext(ctx.runId) : void 0;
      const result = withModelTransportCall(getPluginRegistryForContext(), {
        config: ctx.config,
        signal: lifecycle.propagatedOptions.signal,
        eligible: () => !lifecycle.observer.state.terminalEventEmitted && lifecycle.observer.state.providerAcceptanceKind === void 0,
        recordDiagnostic: (event) => {
          log.info("[model-request-retry] " + JSON.stringify({ runId: ctx.runId, callId: lifecycle.eventBase.callId, provider: ctx.provider, model: ctx.model, ...event }));
        },
        refreshProgress: () => ctx.onOutputDelta?.(),
        publishProgress: (data) => {
          if (progressOwner && progressOwner.sessionKey === ctx.sessionKey &&
            (!ctx.sessionId || !progressOwner.sessionId || progressOwner.sessionId === ctx.sessionId)) {
            emitAgentEventForRunContext({ runId: ctx.runId, sessionKey: ctx.sessionKey, stream: "run_status", data }, progressOwner);
          }
        }
      }, () => streamFn(model, streamContext, lifecycle.propagatedOptions));`,
    ]],
  },
  'dist/builtin-openclaw-Ci5YBsOb.mjs': {
    owner: 'streamWithIdleTimeout',
    uses: ['bindModelTransportActivity'],
    imports: 'import { notifyLlmRequestActivity } from "@openclaw/ai/internal/runtime";\n',
    edits: [[
      'const firstEventTimeoutMs = clampTimeoutMs(getFirstStreamEventTimeoutMs(options) ?? timeoutMs);',
      'const firstEventTimeoutMs = clampTimeoutMs(getFirstStreamEventTimeoutMs(options) ?? timeoutMs);\n' +
      '\t\tbindModelTransportActivity(progress => notifyLlmRequestActivity(streamAbortController.signal, progress));',
    ]],
  },
  'dist/provider-transport-fetch-CFti4TPw.mjs': {
    owner: 'buildGuardedModelFetch',
    uses: ['dispatchModelTransport'],
    edits: [
      ['return async (input, init) => {', 'const dispatchModelFetch = async (input, init, inspectResponse) => {'],
      [
        'response = buildManagedResponse(response, result.release, result.refreshTimeout, localServiceLease);',
        'response = buildManagedResponse(response, result.release, result.refreshTimeout, localServiceLease);\n' +
        '\t\tif (inspectResponse) response = await inspectResponse(response);',
      ],
      ['\n\t};\n}', '\n\t};\n\treturn (input, init) => dispatchModelTransport(model, input, init, dispatchModelFetch);\n}'],
    ],
  },
  'dist/host-prepared-isolated-completion-BLVAwsT8.mjs': {
    owner: 'runHostPreparedIsolatedCompletion',
    uses: ['withModelTransportCall'],
    imports: REGISTRY_IMPORT + 'import { r as getInProcessGatewayRequestContext } from "./gateway-request-scope-DV3FHtde.mjs";\n' +
      'import { t as createSubsystemLogger } from "./subsystem-D4ADSqjr.mjs";\n' +
      'const isolatedModelRetryLog = createSubsystemLogger("llm/isolated-completion");\n',
    edits: [
      ['const assistant = await completeWithPreparedSimpleCompletionModel({',
        `const assistant = await withModelTransportCall(getPluginRegistryForContext(), {
          config: params.config,
          readAdmittingGatewayRegistry: () => getInProcessGatewayRequestContext()?.getGatewayMethodRegistry?.()?.pluginRegistry,
          signal, assertCurrent: params.assertCurrent,
          recordDiagnostic: (event) => {
            const model = params.authorization.model;
            isolatedModelRetryLog.info("[model-request-retry] " + JSON.stringify({ operation: "isolated_completion", provider: model.provider, model: model.id, ...event }));
          }
        }, () => completeWithPreparedSimpleCompletionModel({`],
      ['\n\t});\n\tparams.assertCurrent?.();', '\n\t}));\n\tparams.assertCurrent?.();'],
    ],
  },
  ...MODEL_REQUEST_METADATA_TARGETS,
};

function transform(source, file, target) {
  const { owner, uses, edits, omit = [], verifyBody } = target;
  const imports = `${target.imports ?? ''}import { ${uses.join(', ')} } from "${nativeSupportImport(file, SUPPORT)}";`;
  const range = (target.range ?? functionRange)(source, owner);
  assertCurrentPatchContract(source, CONTRACT, file, false);
  if (source.includes(CONTRACT)) {
    if (!source.includes(imports) || edits.some(([, patched]) => range.text.split(patched).length !== 2) ||
        omit.some(fragment => source.includes(fragment))) {
      throw new Error(`${file}: incomplete model transport bridge`);
    }
    verifyBody?.(range.text);
    return source;
  }
  // 003 also uses the shared module. Reject bindings this target would import a second time.
  if ((target.imports && source.includes(target.imports)) || uses.some(name => source.includes(name))) {
    throw new Error(`${file}: partial model transport bridge`);
  }
  let next = range.text;
  for (const [original, patched] of edits) {
    if (next.split(original).length !== 2) throw new Error(`${file}: model transport boundary changed (${owner})`);
    next = next.replace(original, patched);
  }
  let updated = source.slice(0, range.start) + next + source.slice(range.end);
  for (const fragment of omit) {
    if (updated.split(fragment).length !== 2) throw new Error(`${file}: obsolete model transport binding changed (${owner})`);
    updated = updated.replace(fragment, '');
  }
  return prepend(updated, `// ${CONTRACT}\n${imports}\n`);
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
  for (const { owner, uses, range = functionRange, useCounts = {}, verifyBody } of Object.values(TARGETS)) {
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
