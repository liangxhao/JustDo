'use strict';

// Capability: built-in model request attribution, hidden user turns, and private model context.
// Target: openclaw@2026.12.6 chat schema, ingress, followup queue and model request owner.
// Scope: native chat input admission, queued followup adoption and built-in Completions requests.
// Safety: private projections require the trusted local backend admin. Accepted input attribution
// belongs to one request in the exact native run, physical session and lifecycle generation.
// Remove when: native chat exposes equivalent private projections and one-shot attribution.

const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract, findMatchingDelimiter, nativeSupportImport, nativeSupportModule,
  readRuntimeTextFile, replaceUnique, writeIfChanged,
} = require('./_patch-utils.js');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');
const { functionRange, one } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_AGENT_REQUEST_METADATA_AND_HIDDEN_TURNS_V2026_12_6';
const SUPPORT = 'agent-request-metadata.mjs';
const SUPPORT_SOURCE = path.join(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const GENERATED = 'dist/protocol-validator-ComsoYbI.mjs';

const chatAdmission = 'S.markInputAccepted(!pe&&!W);';
const transcriptProjection = 'transcript:r?.transcript,';
const schemaInput = 'systemInputProvenance:Type.Optional(InputProvenanceSchema),';
const followupAdmission = 'setChannelSourceTurnId(x,T);';
const streamReturn = 'return{serverToolClearingEnabled:L,';
const PRIVATE_FIELD = 'justdoUntrustedContext';
const METADATA_FIELDS = ['justdoUserInitiated', 'justdoHideUserMessage'];
const CHAT_SCHEMA = 'dist/logs-chat-w3pnNuIL.mjs';
const CHAT_HANDLER = 'dist/chat-send-handler-DTe4UJMA.mjs';

const admittedChat = [
  [transcriptProjection, 'transcript: projectPrivateTurnTranscript(r?.transcript, b.p.justdoHideUserMessage, f),'],
  [chatAdmission, chatAdmission + `
        if (b.p.justdoUserInitiated === true)
          recordAcceptedHumanInput(S.sourceRef, getRpcSourceIdentity, E, A, getRpcSourceLifecycleGeneration(S.sourceRef));`],
];
const privateChat = [
  [
    'const u=t.inboundMessage;const d=t.suppressCommandInterpretation',
    'const u=t.inboundMessage;\n\tconst untrustedTurnContext = readPrivateTurnContext(t.p.justdoUntrustedContext, a);\n\tconst d=t.suppressCommandInterpretation',
  ],
  [
    'Body:r,BodyForAgent:r,BodyForCommands:e,',
    'Body: r,\n\t\t\tBodyForAgent: [untrustedTurnContext, r].filter(Boolean).join("\\n\\n"),\n\t\t\tBodyForCommands: e,',
  ],
];

const owners = {
  [CHAT_SCHEMA]: [[
    schemaInput,
    `${schemaInput}\n\t${METADATA_FIELDS.map(name => `${name}: Type.Optional(Type.Boolean()),`).join('\n\t')}\n\t${PRIVATE_FIELD}: Type.Optional(Type.String({ maxLength: 24_000 })),`,
  ]],
  [CHAT_HANDLER]: [...admittedChat, ...privateChat],
  'dist/agent-runner-run-CT09X9Lb.mjs': [[
    followupAdmission, followupAdmission + `
        if (t.session.kind === "session" && !t.preflightFailurePayload)
          transferAcceptedHumanInput(T, t.runId, t.session.key, t.session.current()?.sessionId, t.operation.lifecycleGeneration);`,
  ]],
  'dist/attempt-SHPSUEs_.mjs': [[
    streamReturn, `n.agent.streamFn = await wrapAgentRequestMetadata(n.agent.streamFn, {
    model: t.model, runId: t.runId, sessionKey: t.sessionKey, sessionId: t.sessionId,
    agentId: e.sessionAgentId, storePath: t.storePath,
    generation: t.lifecycleGeneration, assertCurrent: assertRunCurrent
  }, {
    readEntry: readAgentMetadataSessionEntry, streamWithPayloadPatch: patchAgentRequestPayload,
    readSession: readModelMetadataSession, wrapStream: wrapModelRequestMetadataStream,
    readRegistry: getPluginRegistryForContext
  });
  ` + streamReturn,
  ]],
  [GENERATED]: [],
};

const imports = {
  [CHAT_HANDLER]: `import { projectPrivateTurnTranscript, readPrivateTurnContext, recordAcceptedHumanInput } from "./native-support/${SUPPORT}";`,
  'dist/agent-runner-run-CT09X9Lb.mjs': `import { transferAcceptedHumanInput } from "./native-support/${SUPPORT}";`,
  'dist/attempt-SHPSUEs_.mjs': `import { wrapAgentRequestMetadata } from "./native-support/${SUPPORT}";
import { readModelMetadataSession, wrapModelRequestMetadataStream } from "./native-support/model-transport-bridge.mjs";
import { i as getPluginRegistryForContext } from "./gateway-request-scope-D0LXHiIa.mjs";
import { l as readAgentMetadataSessionEntry } from "./session-entry-read-runtime-D8vZhY8o.mjs";
import { t as patchAgentRequestPayload } from "./stream-payload-utils-BsCWKltJ.mjs";`,
};

function desktopKeyChecks(key) {
  return [...METADATA_FIELDS, PRIVATE_FIELD].map(name => `${key} === "${name}" || `).join('');
}

function desktopValueChecks(value) {
  const context = `${value}.${PRIVATE_FIELD}`;
  return [
    ...METADATA_FIELDS.map(name => `(${value}.${name} === void 0 || typeof ${value}.${name} === "boolean")`),
    `(${context} === void 0 || typeof ${context} === "string" && ` +
      `(${context}.length <= 24e3 || ${context}.length <= 48e3 && CodePointCount(${context}) <= 24e3))`,
  ].join(' && ');
}

const nativeValidatorKeys = 'External[262].test(t)||check_2(e[t]))';
const nativeValidatorTail = '&&check_50(e.sessionKey)';
const pristineValidatorBoundary = `Object.getOwnPropertyNames(e).every((t,n)=>${nativeValidatorKeys}${nativeValidatorTail}`;
const patchedValidatorBoundary = `Object.getOwnPropertyNames(e).every((t,n)=>${desktopKeyChecks('t')}${nativeValidatorKeys}&& ${desktopValueChecks('e')} ${nativeValidatorTail}`;

function transformGeneratedChatSend(source, relative, current) {
  const check = one([...source.matchAll(/\bvar check_871=e=>[^;]+;/gu)], `${relative}: native chat.send validator`)[0];
  const boundary = current ? patchedValidatorBoundary : pristineValidatorBoundary;
  if (check.split(boundary).length !== 2)
    throw new Error(`${relative}: native closed ChatSend validation is incomplete or changed`);
  return current ? source : `// ${CONTRACT}\n${source.replace(check, () =>
    replaceUnique(check, pristineValidatorBoundary, patchedValidatorBoundary, relative))}`;
}

function transformSource(source, relative) {
  assertCurrentPatchContract(source, CONTRACT, relative, false);
  const current = source.includes(CONTRACT);
  if (source.includes('RUNTIME_PRIVATE_UNTRUSTED_CONTEXT_V'))
    throw new Error(`${relative}: separate private context patch has retired; rebuild the pristine runtime`);
  if (relative === GENERATED) return transformGeneratedChatSend(source, relative, current);
  const additions = imports[relative];
  const sections = {
    [CHAT_HANDLER]: [['handleChatSendWithStorage', admittedChat], ['prepareChatSendUserTurn', privateChat]],
    'dist/agent-runner-run-CT09X9Lb.mjs': [['executeFollowupTurn', owners[relative]]],
    'dist/attempt-SHPSUEs_.mjs': [['prepareEmbeddedAttemptTransport', owners[relative]]],
  };
  if (current) {
    assertCurrentPatchContract(source, CONTRACT, relative);
    if (additions && !source.includes(additions))
      throw new Error(relative + ': incomplete agent request metadata');
  }
  let next = source;
  for (const [owner, edits] of sections[relative] ?? [[undefined, owners[relative]]]) {
    const section = owner ? functionRange(next, owner) : { start: 0, end: next.length, text: next };
    if (current && edits.every(([, after]) => section.text.split(after).length === 2)) continue;
    if (current || edits.some(([, after]) => section.text.includes(after)) || additions && source.includes(additions))
      throw new Error(`${relative}: incomplete agent request metadata or private context`);
    const replacement = edits.reduce((body, [before, after]) => replaceUnique(body, before, after, relative), section.text);
    next = next.slice(0, section.start) + replacement + next.slice(section.end);
  }
  return current ? next : `// ${CONTRACT}\n${additions ? additions + '\n' : ''}${next}`;
}

function readBundledChatSendPredicate(source) {
  const validator = one([...source.matchAll(
    /\bvalidateChatSendParams\d*\s*=\s*(?:\/\* @__PURE__ \*\/ )?createProtocolValidator\d*\(ChatSendParamsSchema\d*,\s*(isChatSendParams\d*)\)/gu,
  )], 'Bundled generated chat validator')[1];
  const forwarded = (name, check) => one([...source.matchAll(new RegExp(
    `\\b${name}\\s*=\\s*\\(([\\w$]+)\\)\\s*=>\\s*(check_${check}\\d*)\\(\\1\\);`, 'gu',
  ))], `Bundled chat validator binding ${name}`)[2];
  const name = forwarded(forwarded(validator, 870), 871);
  const [, value, predicate] = one([...source.matchAll(new RegExp(
    `\\b${name}\\s*=\\s*\\(([\\w$]+)\\)\\s*=>\\s*([^;\\n]+);`, 'gu',
  ))], 'Bundled exact generated ChatSend check');
  const closed = /Object\.getOwnPropertyNames\(([\w$]+)\)\.every\(\(([\w$]+), [\w$]+\) => (.*?)External\d*\[262\]\.test\(\2\) \|\| check_2\d*\(\1\[\2\]\)\) && (.*?)check_50\d*\(\1\.sessionKey\)/u.exec(predicate);
  const guards = closed?.[4]?.replace(/\bCodePointCount\d+\(/gu, 'CodePointCount(');
  if (!closed || closed[1] !== value ||
      closed[3] !== desktopKeyChecks(closed[2]) ||
      guards !== desktopValueChecks(value) + ' && ')
    throw new Error('Bundled native closed ChatSend validation is incomplete or changed');
}

function verifyBundle(source) {
  verifyNativeSupportBindings(source, fs.readFileSync(SUPPORT_SOURCE, 'utf8'), findMatchingDelimiter);
  const schema = one([...source.matchAll(/\bChatSendParamsSchema = closedObject\(\{/gu)], 'Bundled native chat schema');
  const open = schema.index + schema[0].length - 1;
  const fields = source.slice(open, findMatchingDelimiter(source, open, '{', '}', 'Bundled native chat schema'));
  const required = [
    /justdoUserInitiated: ([\w$]+)\.Optional\(\1\.Boolean\(\)\)/u,
    /justdoHideUserMessage: ([\w$]+)\.Optional\(\1\.Boolean\(\)\)/u,
    /justdoUntrustedContext: ([\w$]+)\.Optional\(\1\.String\(\{ maxLength: 24e3 \}\)\)/u,
  ];
  readBundledChatSendPredicate(source);
  if (required.some(pattern => !pattern.test(fields)))
    throw new Error('Bundled native chat fields are incomplete');
  const handlers = {
    handleChatSendWithStorage: [
      /transcript: projectPrivateTurnTranscript\d*\([\w$]+\?\.transcript, [\w$]+\.p\.justdoHideUserMessage, [\w$]+\)/u,
      /([\w$]+)\.markInputAccepted\(![\w$]+ && ![\w$]+\);\s*if \([\w$]+\.p\.justdoUserInitiated === true\)\s*recordAcceptedHumanInput\d*\(\1\.sourceRef, getRpcSourceIdentity\w*, [\w$]+, [\w$]+, getRpcSourceLifecycleGeneration\w*\(\1\.sourceRef\)\)/u,
    ],
    prepareChatSendUserTurn: [
      /const (untrustedTurnContext\d*) = readPrivateTurnContext\d*\([\w$]+\.p\.justdoUntrustedContext, [\w$]+\);[\s\S]*?Body: ([\w$]+),\s*BodyForAgent: \[\1, \2\]\.filter\(Boolean\)\.join\("\\n\\n"\),\s*BodyForCommands: [\w$]+,/u,
    ],
    executeFollowupTurn: [
      /setChannelSourceTurnId\w*\([\w$]+, ([\w$]+)\);\s*if \(([\w$]+)\.session\.kind === "session" && !\2\.preflightFailurePayload\)\s*transferAcceptedHumanInput\(\1, \2\.runId, \2\.session\.key, \2\.session\.current\(\)\?\.sessionId, \2\.operation\.lifecycleGeneration\)/u,
    ],
    prepareEmbeddedAttemptTransport: [
      /([\w$]+)\.agent\.streamFn = await wrapAgentRequestMetadata\(\1\.agent\.streamFn, \{/u,
      /generation: [\w$]+\.lifecycleGeneration,\s*assertCurrent: assertRunCurrent/u,
      /readEntry: withSessionEntryReadOnlyInWorker\w*,\s*streamWithPayloadPatch(?:: streamWithPayloadPatch\w*)?,\s*readSession: readModelMetadataSession,\s*wrapStream: wrapModelRequestMetadataStream,\s*readRegistry: getPluginRegistryForContext\w*\s*\}/u,
    ],
  };
  for (const [owner, binding] of Object.entries(handlers)) {
    const { text } = functionRange(source, owner);
    if (binding.some(pattern => !pattern.test(text)))
      throw new Error('Bundled request metadata is missing native owner binding: ' + owner);
  }
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const supportFile = path.join(root, 'dist', 'native-support', SUPPORT);
  const plans = Object.keys(owners).map(relative => {
    const file = path.join(root, relative);
    const before = readRuntimeTextFile(file);
    return { relative, file, before, after: transformSource(before, relative) };
  });
  const pending = plans.filter(({ before, after }) => before !== after);
  const bundled = fs.existsSync(bundle);
  if (pending.length && (verify || bundled || fs.existsSync(supportFile) || pending.length !== plans.length))
    throw new Error('Incomplete agent request metadata capability');
  if (bundled) verifyBundle(readRuntimeTextFile(bundle));
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, verify || pending.length === 0);
  return pending.filter(({ file, before, after }) => writeIfChanged(file, before, after))
    .map(({ relative }) => relative);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { owners, transformSource },
};
