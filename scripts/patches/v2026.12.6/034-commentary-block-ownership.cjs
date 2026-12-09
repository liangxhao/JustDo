'use strict';

// Capability: filter a signed commentary message before dividing its visible output.
// Target: native non-Responses commentary currently sanitizes each signature in isolation.
// Scope: the subscriber's message, update, and final delivery owners.
// Safety: preserve native phase selection and Responses ownership. Only a published native
// commentary ID may be withdrawn, and its replacement carries no source text metadata.
// Remove when: native commentary applies the whole message's visibility filters before publication.

const fs = require('node:fs');
const path = require('node:path');
const { editNativeSource } = require('../../openclaw/native-support-contract.cjs');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const { functionRange, prepend } = require('./prepared-read-patch-shapes.js');
const {
  assertCurrentPatchContract,
  countOccurrences,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');

const CONTRACT = 'RUNTIME_COMMENTARY_BLOCK_OWNERSHIP_V2026_12_6';
const TARGET = 'dist/embedded-agent-subscribe-B9i2WbO8.mjs';
const REPLAY_TARGET = 'dist/server-chat-progress-snapshot-DAjKcsql.mjs';
const REPLAY_OWNER = 'updateChatRunProgressSnapshot';
const DELIMITER_IMPORT = 'import { s as RUNTIME_CONTEXT_BEGIN_MARKER, l as RUNTIME_CONTEXT_END_MARKER, d as RUNTIME_CONTEXT_HEADER, u as RUNTIME_CONTEXT_FOOTER } from "./types-1FKhjvGg.mjs";';
const STITCH = 'stitchCommentaryContextDelimiter';
const DELIMITER_BODY = `function ${STITCH}(blocks, commentary) {
  const markers = [RUNTIME_CONTEXT_BEGIN_MARKER, RUNTIME_CONTEXT_END_MARKER,
    RUNTIME_CONTEXT_HEADER, RUNTIME_CONTEXT_FOOTER];
  const findDelimiterEnd = (index, prefix) => {
    for (const marker of markers) {
      if (!prefix || prefix.length >= marker.length || !marker.startsWith(prefix)) continue;
      let remainder = marker.slice(prefix.length);
      for (let cursor = index + 1; commentary.has(blocks[cursor]); cursor += 1) {
        const part = blocks[cursor].text;
        const firstLine = part.split(/\\r?\\n/, 1)[0];
        if (firstLine.trimEnd() === remainder) return cursor;
        if (!part || part !== firstLine || !remainder.startsWith(part)) break;
        remainder = remainder.slice(part.length);
      }
    }
    return index;
  };
  const joined = [];
  for (let index = 0; index < blocks.length; index += 1) {
    let block = blocks[index];
    if (commentary.has(block)) {
      for (;;) {
        const prefix = block.text.slice(block.text.lastIndexOf("\\n") + 1).trimStart();
        const end = findDelimiterEnd(index, prefix);
        if (end === index) break;
        block = { ...block, text: block.text + blocks.slice(index + 1, end + 1).map(part => part.text).join("") };
        index = end;
      }
    }
    joined.push(block);
  }
  return joined;
}`;
const HELPER = 'publishOwnedCommentaryMessage';
const BODY = `function ${HELPER}(ctx, message, final = false) {
  if (isResponsesApiAssistantMessage(message)) return false;
  const source = readAgentAssistantSource(message);
  const previous = ctx.state.commentaryMessageOwner;
  const priorId = source && previous?.source === source ? previous.itemId : undefined;
  const blocks = readAssistantTextBlocksForPhase(message, "commentary");
  const itemId = blocks.map(block => parseAssistantTextSignature(block)?.id).find(id => id);
  if (!itemId && !priorId) return false;
  if (!itemId && !final) return true;
  const emit = (owner, text) => ctx.emitAssistantStreamData({
    text, delta: "", replace: true, phase: "commentary", itemId: owner,
    retractCommentary: text === ""
  }, { finalMessage: final });
  if (priorId && priorId !== itemId) emit(priorId, "");
  let nextOwner;
  if (itemId) {
    const directives = createStreamingDirectiveAccumulator();
    const content = ${STITCH}(message.content, new Set(blocks));
    const text = extractAssistantCommentaryText({ ...message, content }, (part, last) => {
      const offset = directives.sourceText.length;
      directives.consume(part, { final: final && last });
      return directives.sourceText.slice(offset);
    });
    if (text || priorId === itemId) emit(itemId, text);
    if (source && text && !final) nextOwner = { source, itemId };
  }
  ctx.state.commentaryMessageOwner = nextOwner;
  return true;
}`;

const OWNERS = [
  ['emitAssistantCommentaryStreamData', [
    ['const r=isResponsesApiAssistantMessage(t);',
      `if (${HELPER}(e, t, n)) return;\nconst r=isResponsesApiAssistantMessage(t);`],
  ]],
  ['handleMessageUpdate', [
    ['const t=extractAssistantCommentaryText(n);if(t){',
      `if (${HELPER}(e, n)) { e.state.nextCommentaryAt = Date.now() + 75; return; }\nconst t=extractAssistantCommentaryText(n);if(t){`],
    ['if(x===\`commentary\`){',
      'const commentarySource = n;\nif(x===`commentary`){'],
    ['const t=isResponsesApiAssistantMessage(f);const n=t&&Boolean(e.state.deltaBuffer);',
      `const t=isResponsesApiAssistantMessage(f);
      if (!t) {
        if (i === "text_delta" && Date.now() < (e.state.nextCommentaryAt ?? 0)) return;
        if (${HELPER}(e, commentarySource)) {
          e.state.nextCommentaryAt = Date.now() + 75;
          return;
        }
        if (readAssistantTextBlocksForPhase(b, "commentary").some(block => parseAssistantTextSignature(block)?.id)) return;
      }
      const n=t&&Boolean(e.state.deltaBuffer);`],
  ]],
  ['handleMessageEnd', [
    ['const u=i.content;promoteThinkingTagsToBlocks(i);',
      `${HELPER}(e, i, true);\nconst u=i.content;promoteThinkingTagsToBlocks(i);`],
  ]],
  ['createReplyDelivery', [
    ['const u=s.trim()?{',
      'const retractCommentary = i?.phase === "commentary" && i.retractCommentary === true && i.replace === true && Boolean(o) && !s;\nconst u=s.trim()||retractCommentary?{'],
    ['progressText:s,...o?{itemId:o}:{}',
      'progressText:s,...retractCommentary?{replace:true}:{},...o?{itemId:o}:{}'],
  ]],
];
const BUNDLE_ALIASES = {
  createReplyDelivery: [['randomUUID', /^randomUUID\d+$/]],
  handleMessageEnd: [['isPromiseLike', /^isPromiseLike\d+$/]],
};
const REPLAY_EDITS = [
  ['const x=t.stream===`item`&&r.kind===`preamble`;',
    'const x=t.stream===`item`&&r.kind===`preamble`;\nconst isCommentaryWithdrawal = x && r.replace === true && r.progressText === "" && Boolean(v);'],
  ['if(x&&!isCompleteAgentPreamble(',
    'if(x&&!isCommentaryWithdrawal&&!isCompleteAgentPreamble('],
  ['if(x&&!(typeof r.progressText===`string`&&r.progressText.trim()))return A',
    'if(x&&!isCommentaryWithdrawal&&!(typeof r.progressText===`string`&&r.progressText.trim()))return A'],
  ['progressText:r.progressText}',
    'progressText:r.progressText,...isCommentaryWithdrawal?{replace:true}:{}}'],
];

function transform(source, file) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const current = countOccurrences(source, CONTRACT) === 1;
  if (countOccurrences(source, DELIMITER_IMPORT) !== Number(current))
    throw new Error(`${file}: invalid commentary delimiter import`);
  for (const [name, body] of [[HELPER, BODY], [STITCH, DELIMITER_BODY]]) {
    if (countOccurrences(source, `function ${name}(`) !== Number(current) ||
      (current && functionRange(source, name).text !== body))
      throw new Error(`${file}: invalid whole commentary projector`);
  }
  const edits = [];
  for (const [name, anchors] of OWNERS) {
    const owner = functionRange(source, name);
    for (const [before, after] of anchors) {
      const shape = current ? after : before;
      if (countOccurrences(owner.text, shape) !== 1 || (!current && owner.text.includes(after)))
        throw new Error(`${file}: partial or changed commentary owner ${name}`);
      if (current) continue;
      const start = owner.start + owner.text.indexOf(before);
      edits.push({ start, end: start + before.length, text: after });
    }
  }
  if (current) return source;
  const initial = functionRange(source, OWNERS[0][0]).start;
  edits.push({ start: initial, end: initial, text: `${DELIMITER_BODY}\n${BODY}\n` });
  return prepend(editNativeSource(source, edits), `// ${CONTRACT}\n${DELIMITER_IMPORT}\n`);
}

function transformReplay(source, file) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const current = countOccurrences(source, CONTRACT) === 1;
  const owner = functionRange(source, REPLAY_OWNER);
  const edits = REPLAY_EDITS.map(([before, after]) => {
    const shape = current ? after : before;
    if (countOccurrences(owner.text, shape) !== 1 || (!current && owner.text.includes(after)))
      throw new Error(`${file}: partial or changed commentary withdrawal replay`);
    const start = owner.start + owner.text.indexOf(before);
    return { start, end: start + before.length, text: after };
  });
  return current ? source : prepend(editNativeSource(source, edits), `// ${CONTRACT}\n`);
}

function processTarget(root, verify) {
  const owners = [[TARGET, transform], [REPLAY_TARGET, transformReplay]].map(([relative, transformOwner]) => {
    const file = path.join(root, relative);
    const source = readRuntimeTextFile(file);
    return { file, source, output: transformOwner(source, file) };
  });
  const pending = owners.filter(({ source, output }) => source !== output);
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  if (pending.length && (verify || bundled || pending.length !== owners.length))
    throw new Error('Native whole commentary ownership missing or mixed');
  if (bundled) {
    const code = readRuntimeTextFile(bundle);
    const [subscriber, replay] = owners;
    assertCurrentPatchContract(code, CONTRACT, bundle, false);
    verifyBundledOwner(subscriber.source, code, STITCH);
    verifyBundledOwner(subscriber.source, code, HELPER);
    for (const [name] of OWNERS) verifyBundledOwner(subscriber.source, code, name, BUNDLE_ALIASES[name]);
    verifyBundledOwner(replay.source, code, REPLAY_OWNER, [['Value', /^(?:Value\d+|value_exports\d*)$/]]);
  }
  return pending.flatMap(({ file, source, output }) =>
    writeIfChanged(file, source, output) ? [path.relative(root, file)] : []);
}

module.exports = {
  applyPatch: root => processTarget(root, false),
  verifyPatch: root => processTarget(root, true),
};
