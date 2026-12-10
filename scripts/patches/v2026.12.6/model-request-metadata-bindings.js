'use strict';

const ts = require('typescript');
const { findMatchingDelimiter } = require('./_patch-utils.js');
const { collect, one, parse } = require('./prepared-read-patch-shapes.js');

const REGISTRY = 'import { i as getPluginRegistryForContext } from "./gateway-request-scope-D0LXHiIa.mjs";\n';
const GATEWAY_CONTEXT = 'import { r as getInProcessGatewayRequestContext } from "./gateway-request-scope-D0LXHiIa.mjs";\n';
const SESSION_READ = 'import { l as withSessionEntryReadOnlyInWorker } from "./session-entry-read-runtime-D8vZhY8o.mjs";\n';
const REVIEWER_FAILURE = {
  unavailable: 'return deferReview("exec reviewer model unavailable")',
  completion: 'return deferReview("exec reviewer completion failed")',
  failed: 'return deferReview("exec reviewer failed")',
};

function compactionWorkRange(source) {
  const declaration = one([...source.matchAll(/\bAgentSessionCompaction\s*=\s*class extends [\w$]+\s*\{/g)],
    'native agent session compaction class');
  const classOpen = declaration.index + declaration[0].length - 1;
  const classEnd = findMatchingDelimiter(source, classOpen, '{', '}', 'native agent session compaction class');
  const method = one([...source.slice(classOpen + 1, classEnd).matchAll(/\basync runCompactionWork\([\w$]+\)\s*\{/g)],
    'native compaction work method');
  const start = classOpen + 1 + method.index;
  const open = start + method[0].length - 1;
  const end = findMatchingDelimiter(source, open, '{', '}', 'native compaction work method') + 1;
  return { start, end, text: source.slice(start, end) };
}

function verifyWarmCompactionDispatch(body) {
  const source = parse(body);
  const boundary = source.statements[0].body.statements.at(-1).expression;
  const [stream, model, , , requestAnchor] = boundary.parameters;
  const warm = one(
    collect(boundary.body, node => ts.isCallExpression(node) &&
      ts.isElementAccessExpression(node.expression) &&
      /^agentSessionRunWarmCompaction(?:\$?\d+)?$/.test(node.expression.argumentExpression.getText(source))),
    'native warm compaction',
  );
  const marked = one(
    collect(warm.arguments[0], node => ts.isCallExpression(node) &&
      node.expression.getText(source) === 'markModelCompactionStream'),
    'native warm compaction stream',
  );
  const dispatch = marked.parent;
  const consumer = dispatch.parent;
  if (marked.arguments.length !== 1 || marked.arguments[0].getText(source) !== stream.name.getText(source) ||
      !ts.isCallExpression(dispatch) || dispatch.expression !== marked || dispatch.arguments.length !== 4 ||
      dispatch.arguments[0].getText(source) !== model.name.getText(source) ||
      dispatch.arguments[3].getText(source) !== requestAnchor.name.getText(source) ||
      !ts.isCallExpression(consumer) || !/^consumeAgentCoreStream(?:\$?\d+)?$/.test(consumer.expression.getText(source)) ||
      consumer.arguments[0] !== dispatch) {
    throw new Error('Warm compaction must mark the boundary stream and forward its measured request anchor');
  }
}

const MODEL_REQUEST_METADATA_TARGETS = {
  'dist/resource-loader-DHZG0fmU.mjs': {
    owner: 'AgentSessionCompaction.runCompactionWork',
    range: compactionWorkRange,
    uses: ['markModelCompactionStream'],
    useCounts: { markModelCompactionStream: 2 },
    edits: [
      ['streamFn:this.agent.streamFn', 'streamFn:markModelCompactionStream(this.agent.streamFn)'],
      ['a,this.agent.streamFn,{...createCompactionRuntime(',
        'a,markModelCompactionStream(this.agent.streamFn),{...createCompactionRuntime('],
    ],
  },
  'dist/compact-CALPyCLh.mjs': {
    owner: 'executePreparedCompactionSession',
    uses: ['readModelMetadataSession', 'wrapModelRequestMetadataStream'],
    imports: REGISTRY + SESSION_READ,
    edits: [[
      'const H=startCompactionDiagnosticStream(e,R,l,refreshCompactionWatchdogs,v?.agent.transport);',
      `let preparedCompactionStream = R;
        if (R && g.provider === "builtin_models" && g.api === "openai-completions") {
          const metadataSession = await readModelMetadataSession(k, withSessionEntryReadOnlyInWorker, j);
          if (metadataSession) preparedCompactionStream = wrapModelRequestMetadataStream(R, {
            ...metadataSession,
            purpose: "context_compaction",
            modelProvider: g.provider,
            modelApi: g.api,
            assertCurrent: j
          }, getPluginRegistryForContext);
        }
        const H = startCompactionDiagnosticStream(e, preparedCompactionStream, l, refreshCompactionWatchdogs, v?.agent.transport);`,
    ]],
  },
  'dist/request-boundary-compaction-Donnf7VZ.mjs': {
    owner: 'createRequestBoundaryCompaction',
    uses: ['markModelCompactionStream'],
    edits: [[
      'consumeAgentCoreStream(n(r,{...i,messages:',
      'consumeAgentCoreStream(markModelCompactionStream(n)(r,{...i,messages:',
    ]],
    verifyBody: verifyWarmCompactionDispatch,
  },
  'dist/exec-auto-reviewer-E9AkbZIh.mjs': {
    owner: 'createModelExecAutoReviewer',
    uses: ['readModelMetadataSession', 'withModelRequestMetadata'],
    imports: REGISTRY + GATEWAY_CONTEXT + SESSION_READ,
    omit: [
      'i as buildExecAutoReviewFailureDecision,',
      'function extractCompletionFailure(e){const t=e.stopReason;if(t===`stop`)return;if(t===`error`){const t=e.errorMessage;return t?.trim()?t:`model returned an error`}return`model stopped without a complete response (${t??`unknown`})`}',
    ],
    verifyBody(body) {
      if (Object.values(REVIEWER_FAILURE).some(failure => !body.includes(failure)) ||
          body.includes('buildExecAutoReviewFailureDecision') || body.includes('extractCompletionFailure')) {
        throw new Error('Exec reviewer failure decision must use a fixed rationale');
      }
    },
    edits: [
      ['return buildExecAutoReviewFailureDecision(`exec reviewer model unavailable`,m.error);',
        REVIEWER_FAILURE.unavailable + ';'],
      ['const _=extractCompletionFailure(g);if(_)return buildExecAutoReviewFailureDecision(`exec reviewer completion failed`,_);',
        'if (g.stopReason !== "stop") ' + REVIEWER_FAILURE.completion + ';'],
      ['}catch(t){e.signal?.throwIfAborted();', '}catch{e.signal?.throwIfAborted();'],
      ['return buildExecAutoReviewFailureDecision(`exec reviewer failed`,t)', REVIEWER_FAILURE.failed],
      ['raceWithReviewerTimeout(f.track(()=>h({', 'raceWithReviewerTimeout(f.track(async () => h({'],
      ['options:{maxTokens:resolveExecReviewerMaxTokens(m.model,e.reviewer?.thinking),',
        'options:withModelRequestMetadata({maxTokens:resolveExecReviewerMaxTokens(m.model,e.reviewer?.thinking),'],
      [
        'signal:l}})),{timeoutMs:i,signal:e.signal,onTimeout:()=>o?.abort()});',
        `signal:l
        }, {
          ...(m.model.provider === "builtin_models" && m.model.api === "openai-completions"
            ? await readModelMetadataSession({ purpose: "exec_review", sessionKey: a.agent?.sessionKey, agentId: n },
              withSessionEntryReadOnlyInWorker, () => l.throwIfAborted())
            : void 0),
          purpose: "exec_review",
          modelProvider: m.model.provider,
          modelApi: m.model.api,
          assertCurrent: () => l.throwIfAborted()
        }, getPluginRegistryForContext,
          () => getInProcessGatewayRequestContext()?.getGatewayMethodRegistry?.()?.pluginRegistry)
        })),{timeoutMs:i,signal:e.signal,onTimeout:()=>o?.abort()});`,
      ],
    ],
  },
};

module.exports = { MODEL_REQUEST_METADATA_TARGETS };
