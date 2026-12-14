'use strict';

// Capability: stream normalized public Completions text without exposing unfinished reasoning tags.
// Target: OpenClaw 2026.12.10 Completions producer, embedded subscriber and bounded replay.
// Scope: the normalized Completions lane and item-owned native display replay.
// Safety: retain native strict parsing, terminal handling and durable reply ownership.
// Remove when: the native transport handles unfinished tags and replay retains preamble projection.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const PROVIDER_TRANSPORT_PATH = 'node_modules/@openclaw/ai/dist/openai-completions-transport-BZVRZ0bi.mjs';
const PROVIDER_PARTITIONER_PATH = 'node_modules/@openclaw/ai/dist/internal/reasoning-tag-text-partitioner.mjs';
const { editNativeSource } = require('../../openclaw/native-support-contract.cjs');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const {
  resolveReasoningTagTransportBinding,
  transformReasoningTagPartitioner,
} = require('./structured-reasoning-stream.js');
const {
  assertCurrentPatchContract,
  countOccurrences,
  isGatewayBundlePath,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');
const {
  functionRange,
  parse,
  collect,
  one,
  same,
  prepend,
} = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_STRUCTURED_REASONING_TEXT_STREAM_V2026_12_10';
const SUBSCRIBER_PATH = 'dist/embedded-agent-subscribe-D-UjNTCF.mjs';
const SNAPSHOT_PATH = 'dist/server-chat-progress-snapshot-HtLzY02m.mjs';
const WIRE_PATH = 'dist/server-chat-D36i7tXd.mjs';
const BUNDLED_GATEWAY_OWNERS = [
  [SUBSCRIBER_PATH, 'handleMessageUpdate'],
  [SUBSCRIBER_PATH, 'createReplyDelivery', [['randomUUID', /^randomUUID\d+$/]]],
  [SNAPSHOT_PATH, 'updateChatRunProgressSnapshot', [['Value', /^value_exports\d*$/]]],
  [WIRE_PATH, 'prepareAgentWirePayload', [
    ['asOptionalRecord', /^asOptionalRecord\d+$/],
    ['readAutomationDisplayState', /^readAutomationDisplayState\d+$/],
  ]],
  [WIRE_PATH, 'mergeAgentTextPayload'],
  [WIRE_PATH, 'createAgentEventHandler', [
    ['readRuntimeConfig', /^readRuntimeConfig\d+$/],
    ['performance', /^performance\d+$/],
    ['logError', /^logError\d+$/],
    ['formatErrorMessage', /^formatErrorMessage\d+$/],
    ['logWarn', /^logWarn\d+$/],
    ['getAgentRunContext', /^getAgentRunContext\d+$/],
    ['readStringValue', /^readStringValue\d+$/],
    ['projectChatErrorDetail', /^projectChatErrorDetail\d+$/],
    ['boundedJsonUtf8Bytes', /^boundedJsonUtf8Bytes\d+$/],
  ]],
];

function mutateOwner(source, owner, edits) {
  const range = functionRange(source, owner);
  const ast = parse(range.text);
  const fn = ast.statements[0];
  const text = node => node.getText(ast);
  const replace = (node, value) => ({ start: node.getStart(ast), end: node.end, text: value });
  const after = (node, value) => ({ start: node.end, end: node.end, text: value });
  const before = (node, value) => ({
    start: node.getStart(ast),
    end: node.getStart(ast),
    text: value,
  });
  const statement = node => node.parent.parent;
  const variable = (name, root = fn) =>
    one(
      collect(root, node => ts.isVariableDeclaration(node) && text(node.name) === name),
      owner + '/' + name,
    );
  const changed = edits({ fn, ast, text, replace, after, before, statement, variable });
  if (!changed.length) return source;
  return (
    source.slice(0, range.start) + editNativeSource(range.text, changed) + source.slice(range.end)
  );
}

function transportPlan(source, file) {
  resolveReasoningTagTransportBinding(source, file);
  return mutateOwner(
    source,
    'processCompletionsStream',
    ({ fn, text, after, before, replace, variable }) => {
      const [output, options] = [fn.parameters[1], fn.parameters[4]].map(parameter =>
        text(parameter.name),
      );
      const strict = one(
        collect(
          fn,
          node =>
            ts.isIfStatement(node) &&
            same(text(node.expression), options + '?.strictReasoningTags') &&
            same(
              text(node.thenStatement).replace(/;$/, ''),
              'reasoningTagTextPartitioner.markStrict()',
            ),
        ),
        'native strict-mode parser',
      );
      const begin = variable('beginReasoning').initializer;
      const following = text(begin.parameters[0].name);
      if (
        !begin.body.statements.some(
          node =>
            ts.isIfStatement(node) &&
            same(
              text(node.expression),
              '!' + following + ' || !reasoningTagTextPartitioner.hasPendingSyntax()',
            ),
        )
      )
        throw new Error('Native reasoning phase custody changed.');
      const flush = variable('flushReasoningTagTextPartitioner').initializer;
      if (!same(text(flush.parameters[0].initializer), 'true'))
        throw new Error('Native reasoning flush recovery flag changed.');
      const terminal = one(
        fn.body.statements.filter(
          node =>
            ts.isExpressionStatement(node) &&
            ts.isCallExpression(node.expression) &&
            text(node.expression.expression) === 'flushReasoningTagTextPartitioner',
        ),
        'native terminal reasoning flush',
      );
      const admission =
        'if (!' +
        options +
        '?.strictReasoningTags) {\n' +
        '\treasoningTagTextPartitioner.markStructured();\n' +
        '\t' +
        output +
        '.openclawDelivery = {...' +
        output +
        '.openclawDelivery, structuredTextStreaming: true};\n' +
        '}\n';
      const pending =
        'if (!terminal && ' +
        output +
        '.openclawDelivery?.structuredTextStreaming === true &&' +
        ' reasoningTagTextPartitioner.hasPendingSyntax()) return;\n';
      const current = begin.body.statements.find(node => text(node).includes('markStructured'));
      if (current) {
        if (
          !same('(() => {' + text(current) + '})', '(() => {' + admission + '})') ||
          !same('(() => {' + text(flush.body.statements[0]) + '})', '(() => {' + pending + '})') ||
          flush.parameters.length !== 2 ||
          text(flush.parameters[1].name) !== 'terminal' ||
          !same(text(flush.parameters[1].initializer), 'false') ||
          !same(text(terminal.expression), 'flushReasoningTagTextPartitioner(true, true)')
        )
          throw new Error('Partial structured Completions stream.');
        return [];
      }
      if (
        begin.body.statements[0].getStart() <= strict.end ||
        flush.parameters.length !== 1 ||
        !same(text(terminal.expression), 'flushReasoningTagTextPartitioner()') ||
        text(flush).includes('structuredTextStreaming')
      )
        throw new Error('Unexpected native Completions stream boundary.');
      const nativeRecovery = flush.parameters[0];
      return [
        before(begin.body.statements[0], admission),
        after(nativeRecovery, ', terminal = false'),
        before(flush.body.statements[0], pending),
        replace(terminal.expression, 'flushReasoningTagTextPartitioner(true, true)'),
      ];
    },
  );
}

function subscriberPlan(source) {
  return mutateOwner(source, 'handleMessageUpdate', ({ fn, text, replace, variable }) => {
    const frame = text(fn.parameters[0].name);
    const delivery = one(
      collect(
        fn,
        node =>
          ts.isCallExpression(node) &&
          text(node.expression) === frame + '.emitAssistantStreamData' &&
          node.arguments[1]?.properties?.some(p => p.name?.getText() === 'emitPartialReply'),
      ),
      'partial delivery',
    );
    const gate = one(
      delivery.arguments[1].properties.filter(p => p.name?.getText() === 'emitPartialReply'),
      'native partial reply gate',
    ).initializer;
    const partial = variable('f');
    if (!same(text(partial.initializer), 'o'))
      throw new Error('Native subscriber message source changed.');
    const reply = one(
      delivery.arguments[0].properties.filter(p => p.name?.getText() === 'text'),
      'native partial reply text',
    ).initializer;
    if (
      !ts.isPropertyAccessExpression(reply) ||
      !ts.isIdentifier(reply.expression) ||
      reply.name.text !== 'text'
    )
      throw new Error('Native partial reply content binding changed.');
    const original = '!' + text(reply.expression) + '.hold';
    const next = original + ' && f.openclawDelivery?.structuredTextStreaming !== true';
    if (same(text(gate), next)) return [];
    if (!same(text(gate), original)) throw new Error('Native partial reply gate changed.');
    return [replace(gate, next)];
  });
}

function preambleWirePlan(source) {
  let next = mutateOwner(source, 'prepareAgentWirePayload', ({ fn, text, replace }) => {
    const event = text(fn.parameters[0].name);
    const branch = one(
      collect(
        fn,
        node =>
          ts.isIfStatement(node) &&
          same(
            text(node.expression),
            event + '.stream === "item" && ' + event + '.data.kind === "preamble"',
          ),
      ),
      'native preamble producer',
    );
    const assignment = branch.thenStatement.expression;
    if (!ts.isBinaryExpression(assignment) || !ts.isObjectLiteralExpression(assignment.right))
      throw new Error('Native preamble wire payload changed.');
    const payload = text(assignment.left);
    const owner = event + '.assistantProjection';
    const original =
      '({' +
      '...' +
      payload +
      ', preamble: ' +
      owner +
      '?.replace ? { retainedText: ' +
      owner +
      '.text } : {} })';
    const retained =
      owner +
      '?.replace && typeof ' +
      owner +
      '.text === "string" &&' +
      ' typeof ' +
      owner +
      '.itemId === "string" && ' +
      owner +
      '.itemId.length > 0';
    const replacement =
      '{ ...' +
      payload +
      ', preamble: ' +
      owner +
      '?.replace ? { retainedText: ' +
      owner +
      '.text } : {}, ' +
      '...(' +
      retained +
      ' ? { data: { ...' +
      payload +
      '.data, retainedAssistantItemId: ' +
      owner +
      '.itemId } } : {}) }';
    if (same('(' + text(assignment.right) + ')', '(' + replacement + ')')) return [];
    if (!same('(' + text(assignment.right) + ')', original))
      throw new Error('Native preamble owner projection changed.');
    return [replace(assignment.right, replacement)];
  });
  const wireChanged = source !== next;
  const beforeMerge = next;
  next = mutateOwner(next, 'mergeAgentTextPayload', ({ fn, text, replace }) => {
    const branch = one(
      fn.body.statements.filter(
        node => ts.isIfStatement(node) && text(node.expression).includes('preamble?.retainedText'),
      ),
      'native preamble coalescing',
    );
    if (
      !same(
        text(branch.expression),
        'n.stream === "item" && n.data.kind === "preamble" && n.preamble?.retainedText === void 0 && r.preamble?.retainedText !== void 0',
      )
    )
      throw new Error('Native preamble coalescing guard changed.');
    const packet = branch.thenStatement.expression;
    const original = '({ ...n, preamble: r.preamble })';
    const replacement =
      '{ ...n, preamble: r.preamble, ' +
      '...(typeof r.data.retainedAssistantItemId === "string" ' +
      '? { data: { ...n.data, retainedAssistantItemId: r.data.retainedAssistantItemId } } : {}) }';
    if (same('(' + text(packet) + ')', '(' + replacement + ')')) return [];
    if (!same('(' + text(packet) + ')', original)) throw new Error('Partial preamble coalescing.');
    return [replace(packet, replacement)];
  });
  if (wireChanged !== (beforeMerge !== next)) throw new Error('Partial preamble wire projection.');
  return next;
}

function snapshotPlan(source) {
  const owner = functionRange(source, 'updateChatRunProgressSnapshot');
  const startup =
    't.stream===`assistant`&&Boolean(e?.entries.some(({facts:e})=>e.stream===`run_status`||e.stream===`lifecycle`&&(e.data.phase===`fallback_step`||e.data.phase===`finishing`)))';
  const ownsText = 'const ownsAssistantText = t.stream === "assistant" && typeof r.itemId === "string" && r.itemId.length > 0 && typeof r.text === "string";';
  const previousAssistant = `const previousAssistant = ownsAssistantText
    ? e?.entries.find(entry => entry.kind === "event" && entry.facts.stream === "assistant" &&
        entry.facts.data.assistantTextSnapshot === true && entry.facts.data.itemId === r.itemId)?.event
    : undefined;`;
  const ownedData = `ownsAssistantText ? {
    assistantTextSnapshot: true, itemId: r.itemId, text: r.text, replace: true,
    progressSegmentFirstSeq: previousAssistant?.data.progressSegmentFirstSeq ?? previousAssistant?.seq ?? t.seq,
    progressSegmentStartedAt: previousAssistant?.data.progressSegmentStartedAt ?? previousAssistant?.ts ?? t.ts
  } : {}`;
  const updatePreview = `if (x && typeof t.preamble?.retainedText === "string" && typeof r.retainedAssistantItemId === "string") {
    const index = A.entries.findIndex(({ facts }) => facts.stream === "assistant" &&
      facts.data.assistantTextSnapshot === true && facts.data.itemId === r.retainedAssistantItemId);
    if (index >= 0) {
      const prior = A.entries[index];
      if (prior.kind === "event") {
        const packet = { ...prior.event, data: { ...prior.event.data, text: t.preamble.retainedText } };
        let result = captureProgressEvent(packet, undefined);
        if (!result || A.byteLength - prior.byteLength + result.byteLength > CHAT_RUN_PROGRESS_MAX_BYTES) {
          delete packet.data.text;
          result = captureProgressEvent(packet, undefined);
        }
        if (result && A.byteLength - prior.byteLength + result.byteLength <= CHAT_RUN_PROGRESS_MAX_BYTES) {
          A.entries[index] = result;
          A.byteLength += result.byteLength - prior.byteLength;
        } else {
          A.entries.splice(index, 1);
          A.byteLength -= prior.byteLength;
        }
      }
    }
  }`;
  const retainedPreamble = `const ownsRetainedPreamble = event =>
    typeof event?.preamble?.retainedText === "string" &&
    typeof event.data.retainedAssistantItemId === "string" && event.data.retainedAssistantItemId.length > 0;
  const retainedPreamble = !x ? undefined : typeof t.preamble?.retainedText === "string"
    ? (ownsRetainedPreamble(t) ? t : undefined)
    : (ownsRetainedPreamble(j) ? j : undefined);`;
  const boundedFallback = `if (!I && retainedPreamble) {
    delete P.preamble;
    delete P.data.retainedAssistantItemId;
    I = captureProgressEvent(P, F);
  }
  if (!I && ownsAssistantText) {
    delete N.text;
    I = captureProgressEvent(P, F);
  }`;
  const anchors = [
    ['const _=' + startup + ';', ownsText + '\n' + previousAssistant + '\nconst _=(' + startup + ')||ownsAssistantText;'],
    ['A.lastSeq=t.seq;', 'A.lastSeq=t.seq;\n' + updatePreview + '\n'],
    ['const j=v?A.entries.find(({facts:e})=>matchesPreamble(e))?.facts:void 0;',
      'const j=v?A.entries.find(entry=>entry.kind==="event"&&matchesPreamble(entry.facts))?.event:void 0;'],
    ['if(e.stream===`run_status`||e.stream===`assistant`||g&&e.stream===`compaction`',
      'if(e.stream===`run_status`||e.stream===`assistant`&&(e.data.assistantTextSnapshot!==true||ownsAssistantText&&e.data.itemId===r.itemId)||g&&e.stream===`compaction`'],
    ['}:_?{}:x?{kind:`preamble`', '}:_?(' + ownedData + '):x?{kind:`preamble`'],
    ['const P={runId:t.runId,seq:t.seq,stream:t.stream,ts:j?.ts??t.ts,data:N,',
      retainedPreamble + '\nconst P={runId:t.runId,seq:t.seq,stream:t.stream,ts:j?.ts??t.ts,' +
      'data:retainedPreamble?{...N,retainedAssistantItemId:retainedPreamble.data.retainedAssistantItemId}:N,' +
      '...retainedPreamble?{preamble:retainedPreamble.preamble}:{},'],
    ['let I=captureProgressEvent(P,F);', 'let I=captureProgressEvent(P,F);\n' + boundedFallback + '\n'],
  ];
  const current = owner.text.includes(ownsText);
  const changes = [];
  for (const [before, after] of anchors) {
    const shape = current ? after : before;
    if (countOccurrences(owner.text, shape) !== 1 || (!current && owner.text.includes(after)))
      throw new Error('Native bounded progress replay changed: ' + before.slice(0, 54));
    if (current) continue;
    const start = owner.text.indexOf(before);
    changes.push({ start, end: start + before.length, text: after });
  }
  return current ? source : source.slice(0, owner.start) + editNativeSource(owner.text, changes) + source.slice(owner.end);
}


function sameStatement(actual, expected) {
  return same('(() => {' + actual + '})', '(() => {' + expected + '})');
}

function assistantDisplayPlan(source) {
  return mutateOwner(source, 'createReplyDelivery', ({ fn, text, replace }) => {
    const lane = one(
      collect(
        fn,
        node =>
          ts.isConditionalExpression(node) &&
          /^[\w$]+\?\.finalMessage\s*\|\|\s*[\w$]+\?\.replace$/.test(text(node.condition)),
      ),
      'native assistant display lane',
    );
    const displayUpdate = text(lane.condition.right.expression);
    const delta = `{ itemId: d, delta: ${displayUpdate}?.delta ?? "", replace: false }`;
    const captured = `{ itemId: d, delta: ${displayUpdate}?.delta ?? "", replace: false, snapshotText: p.text }`;
    if (same(text(lane.whenFalse), captured)) return [];
    if (
      !same(text(lane.whenFalse), delta) ||
      !same(
        text(lane.whenTrue),
        `{ itemId: d, text: p.text, replace: ${displayUpdate}?.replace === true }`,
      )
    )
      throw new Error('Native assistant display lane changed.');
    return [replace(lane.whenFalse, captured)];
  });
}

function assistantProgressWirePlan(source) {
  return mutateOwner(source, 'createAgentEventHandler', ({ fn, text, replace, variable }) => {
    const branch = one(
      collect(
        fn,
        node =>
          ts.isIfStatement(node) &&
          same(text(node.expression), 'M && !A && N') &&
          text(node.thenStatement).includes('a.recordProgressEvent('),
      ),
      'native progress admission',
    );
    const record = one(
      collect(
        branch.thenStatement,
        node =>
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'recordProgressEvent',
      ),
      'native progress publisher',
    );
    const [runId, , mode] = record.arguments.map(text);
    const writeProgress = text(record.expression);
    const display = variable('emitAssistantChatProjection').initializer;
    const nativeProjection = one(
      collect(
        display,
        node =>
          ts.isConditionalExpression(node) &&
          ts.isPropertyAccessExpression(node.condition) &&
          node.condition.name.text === 'assistantProjection',
      ),
      'native Chat display projection',
    );
    const suppress = one(
      collect(
        display,
        node =>
          ts.isCallExpression(node) &&
          /^shouldSuppressAssistantEventForLiveChat\d*$/.test(text(node.expression)),
      ),
      'native Chat display suppression',
    );
    if (!same(mode, 'j ? "summary" : "full"'))
      throw new Error('Native progress recording mode changed.');
    const original = `${writeProgress}(${runId}, B, ${mode});`;
    // The Agent wire keeps raw text. The private native assistant projection
    // carries the display owner used for Chat, including commentary retractions.
    const capture = `{
      const projection = ${text(nativeProjection.condition)};
      const progressPayload = B.stream === "assistant" && projection ? {
        ...B,
        data: {
          ...B.data,
          itemId: projection.itemId,
          text: ${text(suppress.expression)}(B.data) ? "" : projection.text ?? projection.snapshotText
        }
      } : B;
      ${writeProgress}(${runId}, progressPayload, ${mode});
    }`;
    if (sameStatement(text(branch.thenStatement), capture)) return [];
    if (!sameStatement(text(branch.thenStatement), original))
      throw new Error('Native progress admission changed.');
    return [replace(branch.thenStatement, capture)];
  });
}

function transform(source, file, kinds) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const candidates = [
    ['transport', transportPlan],
    ['parser', transformReasoningTagPartitioner],
    ['subscriber', subscriberPlan],
    ['subscriber', assistantDisplayPlan],
    ['snapshot', snapshotPlan],
    ['wire', preambleWirePlan],
    ['wire', assistantProgressWirePlan],
  ].filter(([kind]) => kinds.includes(kind));
  let next = source;
  const states = candidates.map(([, apply]) => {
    const updated = apply(next, file);
    const current = next === updated;
    next = updated;
    return current;
  });
  const isBundle = isGatewayBundlePath(file);
  const markers = countOccurrences(source, CONTRACT);
  if (states.every(Boolean) && markers === Number(!isBundle)) return source;
  if (isBundle || markers > 0 || states.some(Boolean))
    throw new Error(file + ': partial structured reasoning delivery; rebuild pristine runtime.');
  return prepend(next, '// ' + CONTRACT + '\n');
}

function processTargets(root, verify) {
  const targets = [
    [PROVIDER_TRANSPORT_PATH, ['transport']],
    [PROVIDER_PARTITIONER_PATH, ['parser']],
    [SUBSCRIBER_PATH, ['subscriber']],
    [SNAPSHOT_PATH, ['snapshot']],
    [WIRE_PATH, ['wire']],
  ];
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const plans = targets.map(([relative, kinds]) => {
    const file = path.join(root, relative);
    const original = readRuntimeTextFile(file);
    return { file, original, next: transform(original, file, kinds) };
  });
  const pristine = plans.filter(({ original, next }) => original !== next);
  if (fs.existsSync(bundle)) {
    if (pristine.length) throw new Error('Missing structured reasoning delivery in bundle sources.');
    const bundled = readRuntimeTextFile(bundle);
    transform(bundled, bundle, ['transport', 'parser']);
    for (const [relative, name, aliases] of BUNDLED_GATEWAY_OWNERS) {
      const source = readRuntimeTextFile(path.join(root, relative));
      verifyBundledOwner(source, bundled, name, aliases);
    }
  }
  if (!pristine.length) return [];
  if (verify || pristine.length !== plans.length)
    throw new Error('Missing or mixed structured reasoning delivery patches.');
  return pristine.flatMap(({ file, original, next }) =>
    writeIfChanged(file, original, next) ? [path.relative(root, file)] : [],
  );
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, CONTRACT },
};
