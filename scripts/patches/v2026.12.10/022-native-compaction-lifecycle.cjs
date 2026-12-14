'use strict';

// Capability: operation-scoped manual compaction and recovery outcomes.
// Target: OpenClaw 2026.12.10 Gateway compaction and native recovery lifecycle.
// Scope: manual operation admission, status, abort, and existing recovery observations.
// Safety: native controller custody, transcript commit and cleanup remain authoritative.
// Remove when: native compaction exposes equivalent operation receipts and recovery events.
const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, findMatchingDelimiter, nativeSupportModule, writeIfChanged } = require('./_patch-utils.js');
const { functionRange } = require('./prepared-read-patch-shapes.js');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');

const CONTRACT = 'RUNTIME_NATIVE_COMPACTION_LIFECYCLE_V2026_12_10';
const SUPPORT = 'compaction-operation.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const TARGETS = {
  schema: 'dist/sessions-CCjckSzI.mjs',
  validator: 'dist/protocol-validator-Bdp3HB6Z.mjs',
  methods: 'dist/core-method-policy-D0tsBA3L.mjs',
  policies: 'dist/session-method-policy-a0_0O_5a.mjs',
  gateway: 'dist/sessions-compact-B1LMsmSk.mjs',
  recovery: 'dist/embedded-agent-QjI5BNOR.mjs',
  marker: 'dist/compact-DeJhQT0o.mjs',
  queued: 'dist/compact.queued-Dr_-N-3w.mjs',
};

const uuid = '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
const edits = {
  schema: [
    [
      'const SessionsCompactParamsSchema=closedObject({key:NonEmptyString,',
      `const SessionsCompactParamsSchema=closedObject({key:NonEmptyString,
operationId: Type.Optional(Type.String({ pattern: "${uuid}", minLength: 36, maxLength: 36 })),`,
    ],
    [
      'completed:Type.Optional(Type.Boolean()),reason:Type.Optional(Type.String())});const SessionDiffFileStatusSchema',
      `completed:Type.Optional(Type.Boolean()),reason:Type.Optional(Type.String()),
outcome: Type.Optional(stringLiteralUnion(["completed", "skipped", "failed", "aborted"])),
ok: Type.Optional(Type.Boolean()),
compacted: Type.Optional(Type.Boolean()),
markerExpected: Type.Optional(Type.Boolean()),
tokensBefore: Type.Optional(Type.Integer({ minimum: 0 })),
tokensAfter: Type.Optional(Type.Integer({ minimum: 0 }))
});const SessionDiffFileStatusSchema`,
    ],
  ],
  validator: [[
    'var check_2532=e=>check_2533(e);',
    `function check_2532(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (!Object.hasOwn(value, "operationId")) return check_2533(value);
  const { operationId: compactionIdDescriptor, ...compactionBase } = Object.getOwnPropertyDescriptors(value);
  const compactionId = compactionIdDescriptor.value;
  return (compactionId === void 0 || (typeof compactionId === "string" && compactionId.length === 36 && /${uuid}/.test(compactionId))) &&
    check_2533(Object.create(Object.getPrototypeOf(value), compactionBase));
}`,
  ]],
  methods: [[
    '[`sessions.compact`,`sessions-compact`,`operator.admin`,`<=2026.7`]',
    '["sessions.compaction.status", "sessions-compact", "operator.admin", "2026.9"],' +
      '["sessions.compaction.abort", "sessions-compact", "operator.admin", "2026.9"],' +
      '[`sessions.compact`,`sessions-compact`,`operator.admin`,`<=2026.7`]',
  ]],
  policies: [[
    '[`sessions.compact`,{fields:[`key`],required:true}]',
    '["sessions.compaction.status", { fields: ["key"], required: true, readOnly: true }],' +
      '["sessions.compaction.abort", { fields: ["key"], required: true }],' +
      '[`sessions.compact`,{fields:[`key`],required:true}]',
  ]],
  gateway: [
    [
      'import{r as readGatewayRequestMutationAuthority}from"./session-mutation-guards-Ca9l6BDP.mjs";',
      `import { r as readGatewayRequestMutationAuthority, t as bindGatewayRequestHandlerMutationAuthority } from "./session-mutation-guards-Ca9l6BDP.mjs";
import { r as sameSessionTranscriptStorePath } from "./transcript-store-identity-rkyOixps.mjs";
import { createCompactionOperationHandlers, readManualCompactionOperation } from "./native-support/${SUPPORT}";`,
    ],
    [
      'const sessionCompactHandlers={"sessions.compact":async e=>{',
      'const nativeCompactionHandlers={"sessions.compact":async e=>{\nconst operation = readManualCompactionOperation(e);',
    ],
    [
      'const assertRequestCurrent=()=>s.assertCurrent();',
      'const assertRequestCurrent=()=>{a?.throwIfAborted();s.assertCurrent()};',
    ],
    [
      'const y=v?.sessionId;',
      `const y=v?.sessionId;
if (y) operation?.bindOwner({ sessionKey: _, agentId: t.agentId ?? f, storePath: d, sessionId: y, lifecycleRevision: v.lifecycleRevision });`,
    ],
    ['const o=randomUUID();', 'const o=operation?.operationId ?? randomUUID();'],
    [
      'if(r.compacted)await recordSessionCompacted({',
      'if(r.compacted)operation?.commit({ sessionId: y, lifecycleRevision: x }, { markerExpected: false });\nif(r.compacted)await recordSessionCompacted({',
    ],
    [
      'emitSessionOperation(r,{operationId:o,operation:`compact`,phase:`start`,',
      'if(!operation)emitSessionOperation(r,{operationId:o,operation:`compact`,phase:`start`,',
    ],
    [
      'const emitCompactionEnd=(e,n)=>emitSessionOperation(r,{',
      'const emitCompactionEnd=(e,n)=>!operation&&emitSessionOperation(r,{',
    ],
    [
      'O=t.entry;S=true;D=e.event.tokensAfter;',
      'O=t.entry;\noperation?.commit(O, { markerExpected: true, tokensBefore: e.event.tokensBefore, tokensAfter: e.event.tokensAfter });\nS=true;D=e.event.tokensAfter;',
    ],
    ['onCommitted:e=>{O=e.entry}', 'onCommitted:e=>{O=e.entry;operation?.adopt(e)}'],
    [
      'if(v.ok&&v.compacted&&(!S||D!==v.result?.tokensAfter)){',
      'if(v.ok&&v.compacted&&v.compactionKind===`native-harness`)operation?.commit(O,v.result);\nif(v.ok&&v.compacted&&(!S||D!==v.result?.tokensAfter)){',
    ],
    [
      'await recordSessionCompacted({sessionKey:t.canonicalKey,operationId:o,sessionId:O.sessionId,',
      'operation?.commit(O,v.result);\nawait recordSessionCompacted({sessionKey:t.canonicalKey,operationId:o,sessionId:O.sessionId,',
    ],
    [
      'export{sessionCompactHandlers};',
      `const sessionCompactHandlers = createCompactionOperationHandlers(nativeCompactionHandlers, {
  assertValidParams, validateSessionsCompactParams, readGatewayRequestMutationAuthority,
  bindGatewayRequestHandlerMutationAuthority, sameSessionTranscriptStorePath, emitSessionOperation, errorShape, ErrorCodes,
});
export{sessionCompactHandlers};`,
    ],
  ],
  recovery: [
    [
      'async function compactEmbeddedRunForRecovery(e,t){',
      `import { recoveryCompactionObservation } from "./native-support/${SUPPORT}";
async function compactEmbeddedRunForRecovery(e,t){`,
    ],
    ['itemId:t.diagId,...r}', 'itemId:t.diagId,operationId:t.diagId,trigger:t.trigger,...r}'],
    [
      'let r={completed:false};emitProgress(`start`);try{',
      `let r={completed:false};
let compactionResult;
const recoveryStartedAt = Date.now();
emitProgress("start");
const recoveryHeartbeat = setInterval(() => {
  try { emitProgress("update", { elapsedMs: Date.now() - recoveryStartedAt }); } catch {}
}, 5000);
recoveryHeartbeat.unref?.();
try{`,
    ],
    [
      'const a=await executeRecoveryCompaction(e,t,n);if(a.result.ok&&a.result.compacted){',
      'const a=await executeRecoveryCompaction(e,t,n);compactionResult=a.result;if(a.result.ok&&a.result.compacted){',
    ],
    [
      'return a}finally{emitProgress(`end`,r)}',
      `return a}finally{
  clearInterval(recoveryHeartbeat);
  emitProgress("end", { ...r, ...recoveryCompactionObservation(compactionResult,e.runParams.abortSignal) });
}`,
    ],
  ],
  marker: [[
    'result:{sessionTarget:q,summary:H.summary,firstKeptEntryId:H.firstKeptEntryId,',
    'result:{markerExpected:true,sessionTarget:q,summary:H.summary,firstKeptEntryId:H.firstKeptEntryId,',
  ]],
  queued: [[
    'tokensBefore:T.result.tokensBefore,tokensAfter:O,details:F',
    'markerExpected:T.result.markerExpected === true,tokensBefore:T.result.tokensBefore,tokensAfter:O,details:F',
  ]],
};


function transform(source, kind, file) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const marker = `/*${CONTRACT}*/`;
  const markerStart = source.indexOf(marker);
  const current = markerStart >= 0;
  if (current && source.indexOf(marker, markerStart + marker.length) >= 0) throw new Error(`${file}: duplicate compaction contract`);
  for (const [before, after] of edits[kind]) {
    if (!current && source.includes(after)) throw new Error(`${file}: unmarked compaction owner seam`);
    const needle = current ? after : before;
    const start = source.indexOf(needle);
    if (start < 0 || source.indexOf(needle, start + needle.length) >= 0) {
      throw new Error(`${file}: compaction owner seam changed or is partial: ${before.trim().split('\n')[0]}`);
    }
    if (!current) source = source.slice(0, start) + after + source.slice(start + before.length);
  }
  return current ? source : `${marker}\n${source}`;
}

function verifyBundle(source) {
  const support = fs.readFileSync(SUPPORT_SOURCE, 'utf8');
  for (const owner of [TARGETS.gateway, TARGETS.recovery]) {
    verifyNativeSupportBindings(source, support, findMatchingDelimiter, {
      module: SUPPORT,
      owner: path.posix.basename(owner),
    });
  }
  const recovery = functionRange(source, 'compactEmbeddedRunForRecovery').text;
  const events = [...recovery.matchAll(/\bemitProgress\d*\("(start|update|end)"/gu)].map(([, phase]) => phase);
  if (events.join(',') !== 'start,update,end' || !/recoveryCompactionObservation\d*\(/u.test(recovery) ||
      !/\.prepareRecoveryOwner\(\)/u.test(recovery) || !/executeRecoveryCompaction\d*\(/u.test(recovery)) {
    throw new Error('Bundled recovery compaction publication changed');
  }
  if (!/\bsessionCompactHandlers\s*=\s*createCompactionOperationHandlers\d*\(nativeCompactionHandlers\d*,/u.test(source) ||
      !/\bvalidateSessionsCompactParams\s*=\s*[^\n]*createProtocolValidator\w*\(SessionsCompactParamsSchema, isSessionsCompactParams\)/u.test(source) ||
      !/\bisSessionsCompactParams\s*=\s*\(?\w+\)?\s*=>\s*check_2532\(/u.test(source)) {
    throw new Error('Bundled manual compaction protocol or handler changed');
  }
  for (const method of ['status', 'abort']) {
    if (!source.includes(`"sessions.compaction.${method}", "sessions-compact", "operator.admin"`)) {
      throw new Error(`Bundled compaction ${method} descriptor changed`);
    }
  }
  const markerOwners = {
    executePreparedCompactionSession: /markerExpected:\s*true,\s*sessionTarget:/u,
    executeQueuedContextEngineCompaction: /markerExpected:\s*\w+\.result\.markerExpected === true,/u,
  };
  for (const [owner, pattern] of Object.entries(markerOwners)) {
    if (!pattern.test(functionRange(source, owner).text)) throw new Error(`Bundled compaction marker changed: ${owner}`);
  }
}

function processTargets(root, verify) {
  const plans = Object.entries(TARGETS).map(([kind, relative]) => {
    const file = path.join(root, relative);
    const source = fs.readFileSync(file, 'utf8');
    return { file, relative, source, next: transform(source, kind, relative) };
  });
  const supportFile = path.join(root, 'dist', 'native-support', SUPPORT);
  const states = [...plans.map(plan => plan.source === plan.next), fs.existsSync(supportFile)];
  if (states.some(Boolean) && states.some(state => !state)) throw new Error('Mixed compaction owners; rebuild the pristine runtime');
  if (verify && !states.every(Boolean)) throw new Error('Compaction owners are missing');
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) {
    if (!states.every(Boolean)) throw new Error('Bundled compaction requires patched source owners');
    verifyBundle(fs.readFileSync(bundle, 'utf8'));
  }
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, verify);
  return plans.flatMap(plan => !verify && writeIfChanged(plan.file, plan.source, plan.next) ? [plan.relative] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { TARGETS, transform, verifyBundle },
};
