'use strict';

// Capability: route native web_fetch through the desktop browser proxy preference.
// Target: pristine openclaw@2026.12.10 only selects the Gateway environment proxy.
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
const { collect, functionRange, one, parse, prepend } = require('./prepared-read-patch-shapes.js');
const ts = require('typescript');
const {
  canonicalHelper,
  verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');

const TOOL = 'dist/web-fetch-C7oBp1v1.mjs';
const GUARD = 'dist/fetch-guard-BRngjaTG.mjs';
const SUPPORT = 'web-fetch-browser-route.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const CONTRACT = 'RUNTIME_BROWSER_WEB_FETCH_ROUTE_V2026_12_10';
const TOOL_IMPORT = 'import { createBrowserWebFetchRoute } from "' + nativeSupportImport(TOOL, SUPPORT) + '";';
const ROUTE_ARGUMENT = 'browserWebFetchRoute:createBrowserWebFetchRoute(Math.max(p,DEFAULT_ERROR_MAX_BYTES)),';
const TOOL_CALL = 'lookupFn:S,useEnvProxy:h,policy:x,';
const DISPATCH_BEGIN = 'const S=u===GUARDED_FETCH_MODE.TRUSTED_EXPLICIT_PROXY';
const DISPATCH_END = 'const j={...g?{...g}:{},redirect:`manual`,';
const NATIVE_SEND = 'N?fetchWithRuntimeDispatcher(i.toString(),j):c.fetchImpl(i.toString(),j)';
const NATIVE_INITIATION = 'const n=e.beforeRequest?.();if(isPromiseLike(n)){Promise.resolve(n).catch(()=>void 0);throw new TypeError(`beforeRequest must be synchronous.`)}t?.();F=true;';
const BROWSER_DISPATCH = `if (e.browserWebFetchRoute) {
  assertHostnameAllowedWithPolicy(i.hostname, b);
  m = await e.browserWebFetchRoute(i.toString(), j, {
    initiate: initiateBrowserRoutedRequest,
    prepareDirect: async () => {
      const pinned = await resolvePinnedHostname();
      return { addresses: pinned.addresses, createDispatcher: () => createPinnedDispatcher(pinned, { mode: 'direct' }, b, e.timeoutMs, e.streamTimeoutMs) };
    },
    createProxyDispatcher: proxyUrl => createPolicyDispatcherWithoutPinnedDns({ mode: 'explicit-proxy', proxyUrl }, e.timeoutMs, e.streamTimeoutMs),
    fetchPrepared: async createDispatcher => {
      a = createDispatcher();
      try {
        return await fetchWithRuntimeDispatcher(i.toString(), { ...j, dispatcher: a });
      } catch (error) {
        await closeDispatcher(a);
        a = null;
        throw error;
      }
    }
  });
}`;
const NATIVE_DISPATCH = 'm=await r.initiate(()=>{' + NATIVE_INITIATION + 'return withOutboundHttpFamily(e.outboundHttpFamily,()=>' + NATIVE_SEND + ')})';
const INITIATION = 'const initiateBrowserRoutedRequest=dispatch=>r.initiate(()=>{' + NATIVE_INITIATION + 'return withOutboundHttpFamily(e.outboundHttpFamily,dispatch)});';

function variableRange(source, name) {
  const ast = parse(source);
  const declaration = one(collect(ast, node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
    node.name.text === name && node.initializer && ts.isArrowFunction(node.initializer)), name);
  const start = declaration.initializer.getStart(ast);
  const end = declaration.initializer.end;
  return { start, end, text: source.slice(start, end) };
}

function editRange(source, { start, end, text }, edit) {
  return source.slice(0, start) + edit(text) + source.slice(end);
}

function toolEdit(source) {
  const next = editRange(source, variableRange(source, 'fetchWebPayload'), body => replaceUnique(
    body, TOOL_CALL, TOOL_CALL.replace('policy:x,', ROUTE_ARGUMENT + 'policy:x,'), 'managed web fetch route argument',
  ));
  return prepend(next, '// ' + CONTRACT + '\n' + TOOL_IMPORT + '\n');
}

function guardEdit(source) {
  const next = editRange(source, functionRange(source, 'fetchWithSsrFGuardInternal'), body => {
    const start = body.indexOf(DISPATCH_BEGIN);
    const limit = body.indexOf(DISPATCH_END, start);
    if (start < 0 || limit < 0 || body.lastIndexOf(DISPATCH_BEGIN) !== start || body.lastIndexOf(DISPATCH_END) !== limit) {
      throw new Error('Native web fetch dispatcher selection changed.');
    }
    const scoped = body.slice(0, start) + 'if(!e.browserWebFetchRoute){' + body.slice(start, limit) + '}' + body.slice(limit);
    return replaceUnique(scoped, NATIVE_DISPATCH, INITIATION + BROWSER_DISPATCH +
      ' else m=await initiateBrowserRoutedRequest(()=>'+NATIVE_SEND+')', 'native web fetch guarded dispatch');
  });
  return prepend(next, '// ' + CONTRACT + '\n');
}

function verifyTool(source, bundle = false) {
  const payload = variableRange(source, 'fetchWebPayload').text;
  const ast = parse(payload);
  const route = one(collect(ast, node => ts.isPropertyAssignment(node) && node.name.getText(ast) === 'browserWebFetchRoute'),
    'native web fetch route property');
  if ((!bundle && !source.includes(TOOL_IMPORT)) ||
      !canonicalHelper(route.initializer.getText(ast)).trim().match(/^createBrowserWebFetchRoute\(Math\.max\([\w$]+,DEFAULT_ERROR_MAX_BYTES[$\w]*\)\);?$/u) ||
      !ts.isObjectLiteralExpression(route.parent) || !ts.isCallExpression(route.parent.parent) || !ts.isAwaitExpression(route.parent.parent.parent) ||
      !route.parent.properties.some(prop => prop.name?.getText(ast) === 'useEnvProxy') ||
      !route.parent.properties.some(prop => prop.name?.getText(ast) === 'policy')) {
    throw new Error('Native web fetch browser route must attach only to the guarded request.');
  }
}

function verifyGuard(source, bundle = false) {
  const guard = functionRange(source, 'fetchWithSsrFGuardInternal').text;
  if (!bundle) {
    if (!guard.includes('if(!e.browserWebFetchRoute){' + DISPATCH_BEGIN) || !guard.includes(INITIATION + BROWSER_DISPATCH) ||
        !guard.includes('else m=await initiateBrowserRoutedRequest(()=>'+NATIVE_SEND+')')) {
      throw new Error('Native web fetch browser route guard is incomplete.');
    }
    return;
  }
  const ast = parse(guard);
  const conditions = collect(ast, node => ts.isIfStatement(node) && /\.browserWebFetchRoute$/u.test(node.expression.getText(ast)));
  const nativeSelector = one(conditions.filter(node => ts.isPrefixUnaryExpression(node.expression)), 'native-only dispatcher selector');
  const browserRoute = one(conditions.filter(node => ts.isPropertyAccessExpression(node.expression)), 'native browser route dispatch');
  const route = browserRoute.thenStatement.getText(ast);
  const properties = ['initiate', 'prepareDirect', 'createProxyDispatcher', 'fetchPrepared', 'streamTimeoutMs'];
  if (!nativeSelector.thenStatement.getText(ast).includes('TRUSTED_EXPLICIT_PROXY') || !browserRoute.elseStatement ||
      !browserRoute.elseStatement.getText(ast).includes('initiateBrowserRoutedRequest') ||
      properties.some(property => !route.includes(property)) || !route.includes('assertHostnameAllowedWithPolicy') ||
      !route.includes('resolvePinnedHostname') || !route.includes('closeDispatcher')) {
    throw new Error('Bundled native web fetch browser route guard is incomplete.');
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
