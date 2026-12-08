'use strict';

// Capability: route native web_fetch through the desktop browser proxy preference.
// Target: pristine openclaw@2026.10.7 only selects the Gateway environment proxy.
// Scope: desktop-managed web_fetch only, with a fresh route selection per HTTP(S) hop.
// Safety: preserve native target policy, pinned direct DNS, redirects, cancellation and extraction.
// Remove when: native web_fetch accepts host-owned, asynchronous guarded per-hop routing.
const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  nativeSupportImport,
  nativeSupportModule,
  readRuntimeTextFile,
  replaceUnique,
  writeIfChanged,
} = require('./_patch-utils.js');
const { functionRange, prepend } = require('./prepared-read-patch-shapes.js');
const {
  canonicalHelper,
  verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');

const TOOL = 'dist/openclaw-tools-QaFYBVQi.mjs';
const GUARD = 'dist/fetch-guard-DcwRZd0a.mjs';
const SUPPORT = 'web-fetch-browser-route.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const CONTRACT = 'RUNTIME_BROWSER_WEB_FETCH_ROUTE_V2026_10_7';
const TOOL_IMPORT = 'import { createBrowserWebFetchRoute } from "' + nativeSupportImport(TOOL, SUPPORT) + '";';
const ROUTE_ARGUMENT = 'browserWebFetchRoute: createBrowserWebFetchRoute(Math.max(params.maxResponseBytes, DEFAULT_ERROR_MAX_BYTES)),';

const DISPATCH = [
  'if (params.browserWebFetchRoute) {',
  '  assertHostnameAllowedWithPolicy(parsedUrl.hostname, policyForUrl);',
  '  response = await params.browserWebFetchRoute(parsedUrl.toString(), init, {',
  '    initiate,',
  '    prepareDirect: async () => {',
  '      const pinned = await resolvePinnedHostname();',
  '      return { addresses: pinned.addresses, createDispatcher: () => createPinnedDispatcher(pinned, { mode: "direct" }, policyForUrl, params.timeoutMs) };',
  '    },',
  '    createProxyDispatcher: proxyUrl => createPolicyDispatcherWithoutPinnedDns({ mode: "explicit-proxy", proxyUrl }, params.timeoutMs),',
  '    fetchPrepared: async createDispatcher => {',
  '      dispatcher = createDispatcher();',
  '      try {',
  '        return await fetchWithRuntimeDispatcher(parsedUrl.toString(), { ...init, dispatcher });',
  '      } catch (error) {',
  '        await closeDispatcher(dispatcher);',
  '        dispatcher = null;',
  '        throw error;',
  '      }',
  '    }',
  '  });',
  '}',
].join('\n');

const NATIVE_SEND = 'shouldUseRuntimeFetch ? fetchWithRuntimeDispatcher(parsedUrl.toString(), init) : captureAdmission.fetchImpl(parsedUrl.toString(), init)';
const NATIVE_INITIATION = [
  'const beforeRequestResult = params.beforeRequest?.();',
  'if (isPromiseLike(beforeRequestResult)) {',
  '\tPromise.resolve(beforeRequestResult).catch(() => void 0);',
  '\tthrow new TypeError("beforeRequest must be synchronous.");',
  '}',
  'assertCurrent?.();',
  'initiated = true;',
].join('\n');
const SHARED_INITIATION = 'const initiate = dispatch => effect.initiate(() => {\n' +
  indent(NATIVE_INITIATION, '\t') + '\n\treturn dispatch();\n});';

function editRange(source, owner, edit) {
  const { start, end, text } = functionRange(source, owner);
  return source.slice(0, start) + edit(text) + source.slice(end);
}

function indent(text, prefix) {
  return text.split('\n').map(line => prefix + line).join('\n');
}

function toolEdit(source) {
  const next = editRange(source, 'fetchWebPayload', body => replaceUnique(
    body,
    'useEnvProxy: params.useTrustedEnvProxy,',
    'useEnvProxy: params.useTrustedEnvProxy,\n\t\t\t' + ROUTE_ARGUMENT,
    'managed web fetch route argument',
  ));
  return prepend(next, '// ' + CONTRACT + '\n' + TOOL_IMPORT + '\n');
}

function guardEdit(source) {
  const next = editRange(source, 'fetchWithSsrFGuardInternal', body => {
    const begin = '\t\t\tconst usesTrustedExplicitProxyMode = mode === GUARDED_FETCH_MODE.TRUSTED_EXPLICIT_PROXY';
    const end = '\n\t\t\tconst init = {';
    const start = body.indexOf(begin);
    const limit = body.indexOf(end, start);
    if (start < 0 || limit < 0 || body.lastIndexOf(begin) !== start || body.lastIndexOf(end) !== limit) {
      throw new Error('Native web fetch dispatcher selection changed.');
    }
    const oldDispatcher = body.slice(start, limit);
    const scoped = body.slice(0, start) + '\t\t\tif (!params.browserWebFetchRoute) {\n' +
      indent(oldDispatcher, '\t') + '\n\t\t\t}' + body.slice(limit);
    const base = '\t\t\t\t';
    const native = base + 'response = await effect.initiate(() => {\n' +
      indent(NATIVE_INITIATION, base + '\t') + '\n' + base + '\treturn ' + NATIVE_SEND + ';\n' + base + '});';
    return replaceUnique(scoped, native, indent(SHARED_INITIATION, base) + '\n' + indent(DISPATCH, base) +
      ' else response = await initiate(() => ' + NATIVE_SEND + ');', 'native web fetch guarded dispatch');
  });
  return prepend(next, '// ' + CONTRACT + '\n');
}

function verifyTool(source, bundle = false) {
  const payload = functionRange(source, 'fetchWebPayload').text;
  const guardBinding = payload.match(/const \{ fetchWithWebToolsNetworkGuard(?:: (fetchWithWebToolsNetworkGuard\$?\d+))? \} = await loadWebGuardedFetch(?:\$?\d+)?\(\);/);
  const guardedRequest = payload.match(/await (fetchWithWebToolsNetworkGuard(?:\$?\d+)?)\(\{[^{}]*?\buseEnvProxy: params\.useTrustedEnvProxy,\s*([^\n]+)\s*policy: params\.ssrfPolicy,/);
  const errorBudget = payload.match(/\bmaxBytes: (DEFAULT_ERROR_MAX_BYTES(?:\$?\d+)?)(?=\s*})/)?.[1];
  if ((!bundle && !source.includes(TOOL_IMPORT)) || !guardBinding || !errorBudget ||
      guardedRequest?.[1] !== (guardBinding[1] ?? 'fetchWithWebToolsNetworkGuard') ||
      guardedRequest[2].trim() !== ROUTE_ARGUMENT.replace('DEFAULT_ERROR_MAX_BYTES', errorBudget) ||
      payload.split('createBrowserWebFetchRoute(').length !== 2) {
    throw new Error('Native web fetch browser route must attach only to the guarded request.');
  }
}

function verifyGuard(source, bundle = false) {
  const guard = functionRange(source, 'fetchWithSsrFGuardInternal').text;
  if (!bundle && !guard.includes(indent(DISPATCH, '\t\t\t\t'))) {
    throw new Error('Native web fetch browser route dispatch missing.');
  }
  if (!/if \(!params\.browserWebFetchRoute\) \{\s*const usesTrustedExplicitProxyMode =/.test(guard)) {
    throw new Error('Native web fetch browser route guard is incomplete.');
  }
  const effectBinding = guard.match(/\bconst (effect\d*) = captureEffectAuthority\(\);/)?.[1];
  const normalizeBindings = text => text.replace(/\b(init|initiate)\d+\b/g, '$1')
    .replace(new RegExp(`\\b${effectBinding}\\b`, 'g'), 'effect');
  const dispatch = guard.match(/if \(params\.browserWebFetchRoute\) \{[\s\S]*?\n[ \t]*\}(?=\s*else\s+response = await initiate)/);
  const initiation = guard.match(/const initiate\d* = [\s\S]*?\n[ \t]*\}\);(?=\s*if \(params\.browserWebFetchRoute\))/);
  if (!effectBinding || !dispatch || canonicalHelper(normalizeBindings(dispatch[0])) !== canonicalHelper(DISPATCH) ||
      !initiation || canonicalHelper(normalizeBindings(initiation[0])) !== canonicalHelper(SHARED_INITIATION) ||
      !normalizeBindings(guard).includes('else response = await initiate(() => ' + NATIVE_SEND + ');')) {
    throw new Error('Native web fetch browser route dispatch changed inside guarded HTTP execution.');
  }
}

function verifyBundleSupport(bundle) {
  const owner = functionRange(bundle, 'createBrowserWebFetchRoute').text;
  const current = owner.match(/\bconst id\d* = ([$\w]+)\(\);/u)?.[1];
  const cryptoImports = [...bundle.matchAll(/^import \{([^}\r\n]+)\} from ["']node:crypto["'];\r?$/gm)]
    .flatMap(([, bindings]) => bindings.split(',').map(binding => binding.trim()));
  if (!current || cryptoImports.filter(binding => binding === 'randomUUID as ' + current ||
      (current === 'randomUUID' && binding === current)).length !== 1) {
    throw new Error('Native web fetch browser route ID producer changed.');
  }
  const expected = fs.readFileSync(SUPPORT_SOURCE, 'utf8')
    .replace(/import \{ randomUUID as makeRouteId \} from 'node:crypto';\r?\n/u, '')
    .replace(/\bmakeRouteId\b/g, current);
  verifyNativeSupportBindings(bundle, expected, undefined, { module: SUPPORT, owner: path.basename(TOOL) });
}

function processTargets(root, verify) {
  const targets = [
    { relative: TOOL, transform: toolEdit, verifySource: verifyTool },
    { relative: GUARD, transform: guardEdit, verifySource: verifyGuard },
  ].map(target => {
    const file = path.join(root, target.relative);
    const source = readRuntimeTextFile(file);
    assertCurrentPatchContract(source, CONTRACT, file, false);
    const marked = source.includes(CONTRACT);
    return { ...target, file, source, marked };
  });
  const current = targets.every(target => target.marked);
  const support = path.join(root, 'dist', 'native-support', SUPPORT);
  if (targets.some(target => target.marked !== current) || fs.existsSync(support) !== current) {
    throw new Error('Partial native web fetch browser route; rebuild the pristine runtime.');
  }
  const bundlePath = path.join(root, 'gateway-bundle.mjs');
  if (current) {
    for (const target of targets) target.verifySource(target.source);
    nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, true);
    if (fs.existsSync(bundlePath)) {
      const bundle = readRuntimeTextFile(bundlePath);
      verifyTool(bundle, true);
      verifyGuard(bundle, true);
      verifyBundleSupport(bundle);
    }
    return [];
  }
  if (verify || fs.existsSync(bundlePath) || targets.some(({ source }) => source.includes('browserWebFetchRoute'))) {
    throw new Error('Native web fetch browser route missing or incomplete; rebuild the pristine runtime.');
  }
  const chunks = targets.map(target => {
    const next = target.transform(target.source);
    target.verifySource(next);
    return { ...target, next };
  });
  for (const { file, source, next } of chunks) writeIfChanged(file, source, next);
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE);
  return [TOOL, GUARD, 'dist/native-support/' + SUPPORT];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
