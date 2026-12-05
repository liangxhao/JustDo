'use strict';

const { findMatchingDelimiter } = require('./_patch-utils.js');
const { one } = require('./prepared-read-patch-shapes.js');

const REGISTRY = 'import { i as getPluginRegistryForContext } from "./gateway-request-scope-DV3FHtde.mjs";\n';
const GATEWAY_CONTEXT = 'import { r as getInProcessGatewayRequestContext } from "./gateway-request-scope-DV3FHtde.mjs";\n';
const SESSION_READ = 'import { l as withSessionEntryReadOnlyInWorker } from "./session-entry-read-runtime-B8-EZTzc.mjs";\n';
const REVIEWER_FAILURE = {
  unavailable: 'return deferReview("exec reviewer model unavailable");',
  completion: 'return deferReview("exec reviewer completion failed");',
  failed: 'return deferReview("exec reviewer failed");',
};

function compactionWorkRange(source) {
  const declaration = one([...source.matchAll(/\bAgentSessionCompaction = class extends [$\w]+ \{/g)],
    'native agent session compaction class');
  const classOpen = declaration.index + declaration[0].length - 1;
  const classEnd = findMatchingDelimiter(source, classOpen, '{', '}', 'native agent session compaction class');
  const method = one([...source.slice(classOpen + 1, classEnd).matchAll(/\basync runCompactionWork\([\w$]+\) \{/g)],
    'native compaction work method');
  const start = classOpen + 1 + method.index;
  const open = start + method[0].length - 1;
  const end = findMatchingDelimiter(source, open, '{', '}', 'native compaction work method') + 1;
  return { start, end, text: source.slice(start, end) };
}

const MODEL_REQUEST_METADATA_TARGETS = {
  'dist/settings-manager-DipDVfMv.mjs': {
    owner: 'AgentSessionCompaction.runCompactionWork',
    range: compactionWorkRange,
    uses: ['markModelCompactionStream'],
    useCounts: { markModelCompactionStream: 2 },
    edits: [
      ['streamFn: this.agent.streamFn', 'streamFn: markModelCompactionStream(this.agent.streamFn)'],
      ['compactionThinkingLevel, this.agent.streamFn, createCompactionRuntime(',
        'compactionThinkingLevel, markModelCompactionStream(this.agent.streamFn), createCompactionRuntime('],
    ],
  },
  'dist/compact-Cn8Yr-Sj.mjs': {
    owner: 'executePreparedCompactionSession',
    uses: ['readModelMetadataSession', 'wrapModelRequestMetadataStream'],
    imports: REGISTRY + SESSION_READ,
    edits: [[
      'const compactionReplayEnabled = resolveCompactionReplayEligibility(effectiveModel, {',
      `if (effectiveModel.provider === "builtin_models" && effectiveModel.api === "openai-completions") {
          const metadataSession = await readModelMetadataSession({
            sessionId: sessionTarget.sessionId,
            sessionKey: sessionTarget.sessionKey,
            agentId: sessionTarget.agentId,
            storePath: sessionTarget.storePath
          }, withSessionEntryReadOnlyInWorker, assertActive);
          if (metadataSession) session.agent.streamFn = wrapModelRequestMetadataStream(session.agent.streamFn, {
            ...metadataSession,
            purpose: "context_compaction",
            modelProvider: effectiveModel.provider,
            modelApi: effectiveModel.api,
            assertCurrent: assertActive
          }, getPluginRegistryForContext);
        }
        const compactionReplayEnabled = resolveCompactionReplayEligibility(effectiveModel, {`,
    ]],
  },
  'dist/exec-auto-reviewer-BZnNdjo5.mjs': {
    owner: 'createModelExecAutoReviewer',
    uses: ['readModelMetadataSession', 'withModelRequestMetadata'],
    imports: REGISTRY + GATEWAY_CONTEXT + SESSION_READ,
    omit: [
      ', i as buildExecAutoReviewFailureDecision',
      `function extractCompletionFailure(result) {
\tconst stopReason = result.stopReason;
\tif (stopReason === "stop") return;
\tif (stopReason === "error") {
\t\tconst message = result.errorMessage;
\t\treturn message?.trim() ? message : "model returned an error";
\t}
\treturn \`model stopped without a complete response (\${stopReason ?? "unknown"})\`;
}\n`,
    ],
    verifyBody(body) {
      if (Object.values(REVIEWER_FAILURE).some(failure => !body.includes(failure)) ||
          body.includes('buildExecAutoReviewFailureDecision') || body.includes('extractCompletionFailure')) {
        throw new Error('Exec reviewer failure decision must use a fixed rationale');
      }
    },
    edits: [
      [
        'return buildExecAutoReviewFailureDecision("exec reviewer model unavailable", prepared.error);',
        REVIEWER_FAILURE.unavailable,
      ],
      [
        'const completionFailure = extractCompletionFailure(result);\n\t\t\tif (completionFailure) return buildExecAutoReviewFailureDecision("exec reviewer completion failed", completionFailure);',
        `if (result.stopReason !== "stop") ${REVIEWER_FAILURE.completion}`,
      ],
      [
        '} catch (err) {\n\t\t\tparams.signal?.throwIfAborted();',
        '} catch {\n\t\t\tparams.signal?.throwIfAborted();',
      ],
      [
        'return buildExecAutoReviewFailureDecision("exec reviewer failed", err);',
        REVIEWER_FAILURE.failed,
      ],
      [
        'raceWithReviewerTimeout(work.track(() => completeWithPreparedSimpleCompletionModel({',
        'raceWithReviewerTimeout(work.track(async () => completeWithPreparedSimpleCompletionModel({',
      ],
      [
        'options: {\n\t\t\t\t\tmaxTokens: resolveExecReviewerMaxTokens(prepared.model.maxTokens),',
        'options: withModelRequestMetadata({\n\t\t\t\t\tmaxTokens: resolveExecReviewerMaxTokens(prepared.model.maxTokens),',
      ],
      [
        '\n\t\t\t\t\tsignal\n\t\t\t\t}\n\t\t\t})), {',
        `
          signal
        }, {
          ...(prepared.model.provider === "builtin_models" && prepared.model.api === "openai-completions"
            ? await readModelMetadataSession({ purpose: "exec_review", sessionKey: input.agent?.sessionKey, agentId },
              withSessionEntryReadOnlyInWorker, () => signal.throwIfAborted())
            : void 0),
          purpose: "exec_review",
          modelProvider: prepared.model.provider,
          modelApi: prepared.model.api,
          assertCurrent: () => signal.throwIfAborted()
        }, getPluginRegistryForContext,
          () => getInProcessGatewayRequestContext()?.getGatewayMethodRegistry?.()?.pluginRegistry)
      })), {`,
      ],
    ],
  },
};

module.exports = { MODEL_REQUEST_METADATA_TARGETS };
