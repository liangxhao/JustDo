'use strict';

// Capability: publish bounded display-only model request and tool argument activity.
// Target: openclaw@2026.12.10 does not emit pending tool-call input or request activity counts.
// Scope: the subscriber and both admissions for the request's native activity signal.
// Safety: preserve the original timers, subscriptions, and settled/aborted request fences.
// Remove when: native events expose equivalent bounded live and replay observations.

const fs = require('node:fs');
const path = require('node:path');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');
const { assertCurrentPatchContract, findFilesContaining, findMatchingDelimiter,
  readRuntimeTextFile, replaceUnique, nativeSupportModule, writeIfChanged } = require('./_patch-utils.js');
const { assertTargetPaths, functionRange } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const CONTRACT = 'RUNTIME_RUN_PROGRESS_OBSERVATIONS_V2026_12_10';
const SUPPORT = 'run-progress.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const SUBSCRIBER = 'dist/embedded-agent-subscribe-D-UjNTCF.mjs';
const REQUEST = 'dist/attempt-BZi8em0O.mjs';
const STREAM_OWNER = 'handleMessageUpdate';
const REQUEST_OWNER = 'streamWithIdleTimeout';
const REQUEST_BUNDLE_ALIASES = [
  ['onLlmRequestActivity', /^onLlmRequestActivity\d+$/],
  ['withProviderAcceptanceObserver', /^withProviderAcceptanceObserver\d+$/],
  ['getEventStreamCompletion', /^getEventStreamCompletion\d+$/],
];
const STREAM_ANCHOR = 'const a=updateLiveEditDiffProgress(e.state.liveEditDiffStateById,r);';
const STATE_ANCHOR = 'const d=new AbortController;';
const CREATION_ANCHOR = 'recordActivity(t);finishCreation()';
const ITERATION_ANCHOR = 'recordActivity(t);armTimer(e);if(e&&a&&areDiagnosticsEnabledForProcess())';
const STATE = 'const requestActivity = { lastAt: -Infinity };';
const STREAM = `observeRunStreamProgress(e.state, r, progress => {
    const data = { itemId: "run-stream-progress", kind: "status", phase: "update",
      title: "Stream progress", status: "running", progress };
    emitAgentEvent({ runId: e.params.runId, stream: "item", data });
    runBestEffortCallback({ label: "run stream progress", log: e.log,
      callback: () => e.params.onAgentEvent?.({ stream: "item", data }) });
  });`;
const createRequestObservation = settled =>
  `if (e === true && a && !d.signal.aborted${settled ? ' && !D' : ''}) {
    observeRunRequestActivity(requestActivity, data => { emitAgentEvent({ runId: a, stream: "item", data }); });
  }`;
const PROGRESS_IMPORT = 'import { observeRunStreamProgress } from "./native-support/run-progress.mjs";';
const ACTIVITY_IMPORT = 'import { observeRunRequestActivity } from "./native-support/run-progress.mjs";';
const EVENTS_IMPORT = 'import { a as emitAgentEvent } from "./agent-events-DUnwsgE2.mjs";';

function transform(source, file, owner, edits, imports) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const range = functionRange(source, owner);
  if (source.includes(CONTRACT)) {
    assertCurrentPatchContract(source, CONTRACT, file);
    if (!imports.every(value => source.includes(value)) ||
        !edits.every(([, value]) => range.text.split(value).length === 2)) {
      throw new Error(`${file}: incomplete native progress observation`);
    }
    return source;
  }
  if (range.text.includes('observeRunStreamProgress') || range.text.includes('observeRunRequestActivity'))
    throw new Error(`${file}: partial native progress observation`);
  let body = range.text;
  for (const [anchor, output] of edits) body = replaceUnique(body, anchor, output, file);
  return `// ${CONTRACT}\n${imports.join('\n')}\n` + source.slice(0, range.start) + body + source.slice(range.end);
}

function processTargets(root, verify) {
  const bundle = fs.existsSync(path.join(root, 'gateway-bundle.mjs'));
  const fileGroups = [
    [STREAM_OWNER, SUBSCRIBER, [[STREAM_ANCHOR, `\t${STREAM}\n${STREAM_ANCHOR}`]], [PROGRESS_IMPORT]],
    [REQUEST_OWNER, REQUEST, [
      [STATE_ANCHOR, `${STATE_ANCHOR}\n\t\t${STATE}`],
      [CREATION_ANCHOR, `${CREATION_ANCHOR};\n\t\t\t${createRequestObservation(false)}`],
      [ITERATION_ANCHOR, `recordActivity(t);armTimer(e);\n\t\t\t\t\t${createRequestObservation(true)}\nif(e&&a&&areDiagnosticsEnabledForProcess())`],
    ], [ACTIVITY_IMPORT, EVENTS_IMPORT]],
  ];
  const plans = fileGroups.map(([owner, relative, edits, imports]) => {
    const files = findFilesContaining(root, `function ${owner}(`);
    assertTargetPaths(root, files, [relative, ...(bundle ? ['gateway-bundle.mjs'] : [])], owner);
    const file = path.join(root, relative);
    const before = readRuntimeTextFile(file);
    const after = transform(before, relative, owner, edits, imports);
    return { file, owner, before, after };
  });
  const existingSupport = fs.existsSync(path.join(root, 'dist/native-support', SUPPORT));
  const current = plans.every(({ before, after }) => before === after);
  if (current !== existingSupport || (!current && plans.some(({ before, after }) => before === after)))
    throw new Error('Mixed native progress observation capability');
  if (!current && (verify || bundle)) throw new Error('Native progress observations are missing');
  if (bundle) {
    const source = readRuntimeTextFile(path.join(root, 'gateway-bundle.mjs'));
    verifyNativeSupportBindings(source, fs.readFileSync(SUPPORT_SOURCE, 'utf8'), findMatchingDelimiter);
    for (const { owner, before } of plans) {
      verifyBundledOwner(before, source, owner, owner === REQUEST_OWNER ? REQUEST_BUNDLE_ALIASES : []);
    }
  }
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, current);
  return plans.flatMap(({ file, before, after }) =>
    writeIfChanged(file, before, after) ? [path.relative(root, file)] : []);
}

module.exports = { applyPatch: root => processTargets(root, false), verifyPatch: root => processTargets(root, true) };
