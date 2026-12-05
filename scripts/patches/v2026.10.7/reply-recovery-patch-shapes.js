'use strict';

const ts = require('typescript');
const { functionRange, parse, collect, one, same } = require('./prepared-read-patch-shapes.js');

const exhaustedReply = input => `(Boolean(nextEmptyResponseRetryInstruction) &&
    retryState.emptyResponseAttempts >= 1 && ${input}.attemptAssistant?.stopReason === "toolUse" &&
    incompleteTurnFallbackSafe && !terminalToolPresentation)`;
const exhaustedReasoning = input => `(${input}.attemptAssistant?.content?.some(block =>
  block?.type === "thinking" && ((typeof block.thinking === "string" && block.thinking.trim().length > 0) ||
    (typeof block.thinkingSignature === "string" && block.thinkingSignature.length > 0))) === true)`;
const REPLY_RECOVERY_EDITS = {
  replyResolution: [
    ['resolveEmbeddedRunTerminal', 'incompleteTurnText: incompletePayloadText',
      `incompleteTurnText: incompletePayloadText,
      replyGenerationExhausted: ${exhaustedReasoning('input')}`],
    ['resolveEmbeddedRunTerminal', 'incompleteTurnText, payloadCount, incompleteTurnFallbackSafe',
      `incompleteTurnText, payloadCount, incompleteTurnFallbackSafe,
      replyGenerationExhausted: ${exhaustedReply('input')}`],
    ['completeEmbeddedRun', 'finalAssistantVisibleText: input.prepared.finalAssistantVisibleText',
      `finalAssistantVisibleText: input.prepared.finalAssistantVisibleText,
      ...(input.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {})`],
    ['completeEmbeddedRun', 'fallbackSafe: input.incompleteTurnFallbackSafe ?? false',
      `fallbackSafe: input.incompleteTurnFallbackSafe ?? false,
      ...(input.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {})`],
  ],
  replyMetadata: [
    ['buildRunEntryTerminal', 'const metadata = { terminalReply };',
      `const metadata = { terminalReply,
        ...(meta.replyGenerationExhausted === true && meta.error?.replyGenerationExhausted === true
          ? { replyGenerationExhausted: true } : {}) };`],
  ],
  backendTerminal: [
    ['createAgentCommandLifecycle', '...terminalReply ? { terminalReply } : {}',
      `...terminalReply ? { terminalReply } : {},
        ...(phase === "error" && terminal.metadata.replyGenerationExhausted === true
          ? { replyGenerationExhausted: true } : {})`],
  ],
};
const NATIVE_GOAL_PAUSE = '(patch.status === "failed" || patch.status === "timeout") && entry.goal?.status === "active" && entry.goal.updatedAt <= endedAt';
const GOAL_REPLY_RECOVERY_CHECK = 'goalTerminal.shouldKeepGoalActive(sessionEntry.canonicalKey, params.event, patch)';

function verifyReplyRecoveryBundle(source) {
  const evidence = name => {
    const tree = parse(functionRange(source, name).text);
    const properties = collect(tree, node => ts.isPropertyAssignment(node) &&
      node.name.getText(tree) === 'replyGenerationExhausted');
    return { tree, properties };
  };
  const { tree, properties } = evidence('resolveEmbeddedRunTerminal');
  const input = tree.statements[0].parameters[0].name.text;
  const expected = [
    exhaustedReasoning(input),
    exhaustedReply(input),
  ];
  if (properties.length !== expected.length || properties.some((prop, index) =>
    !same(prop.initializer.getText(tree), expected[index]) ||
    !ts.isCallExpression(prop.parent.parent) || prop.parent.parent.expression.getText(tree) !== 'completeEmbeddedRun'))
    throw new Error('bundle native reply exhaustion producer changed');

  for (const [name, count, guard] of [
    ['completeEmbeddedRun', 2, owner => `${owner.statements[0].parameters[0].name.text}.replyGenerationExhausted === true`],
    ['buildRunEntryTerminal', 1, owner => {
      const params = owner.statements[0].parameters[0].name.text;
      const meta = one(collect(owner, node => ts.isVariableDeclaration(node) &&
        node.initializer?.getText(owner) === `${params}.result.meta`), 'bundle reply result owner').name.text;
      return `${meta}.replyGenerationExhausted === true && ${meta}.error?.replyGenerationExhausted === true`;
    }],
    ['createAgentCommandLifecycle', 1, (_owner, entries) => {
      let emitter = entries[0]?.parent;
      while (emitter && !ts.isArrowFunction(emitter)) emitter = emitter.parent;
      if (!emitter?.parameters[1]) throw new Error('bundle backend terminal emitter changed');
      const [phase, terminal] = emitter.parameters.map(parameter => parameter.name.text);
      return `${phase} === "error" && ${terminal}.metadata.replyGenerationExhausted === true`;
    }],
  ]) {
    const { tree: owner, properties: entries } = evidence(name);
    const expectedGuard = guard(owner, entries);
    if (entries.length !== count || entries.some(prop => {
      const branch = prop.parent.parent;
      return !ts.isConditionalExpression(branch) || !ts.isSpreadAssignment(branch.parent) ||
        !same(branch.getText(owner), `${expectedGuard} ? { replyGenerationExhausted: true } : {}`);
    }))
      throw new Error(`bundle ${name} reply exhaustion evidence changed`);
  }

  const writer = parse(functionRange(source, 'persistPreparedGatewaySessionLifecycleEvent').text);
  const update = one(collect(writer, node => ts.isCallExpression(node) &&
    node.expression.getText(writer) === 'buildUpdatedSessionGoalStatus'), 'bundle Goal pause writer');
  const assignment = update.parent;
  if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    assignment.right !== update || assignment.left.getText(writer) !== 'patch.goal')
    throw new Error('bundle native Goal pause assignment changed');
  let body = assignment;
  while (ts.isParenthesizedExpression(body.parent) || ts.isExpressionStatement(body.parent) ||
    (ts.isBlock(body.parent) && body.parent.statements.length === 1)) body = body.parent;
  const owner = body.parent;
  const condition = ts.isIfStatement(owner) && owner.thenStatement === body ? owner.expression
    : ts.isBinaryExpression(owner) && owner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      owner.right === body ? owner.left : undefined;
  const params = writer.statements[0].parameters[0].name.text;
  const pauseCondition = `${NATIVE_GOAL_PAUSE.replace(/\bentry\b/g, update.arguments[0].getText(writer))} && !${GOAL_REPLY_RECOVERY_CHECK.replace(/\bparams\b/g, params)}`;
  if (!condition || !same(condition.getText(writer), pauseCondition))
    throw new Error('bundle native Goal reply failure pause condition changed');
}

module.exports = {
  NATIVE_GOAL_PAUSE,
  GOAL_REPLY_RECOVERY_CHECK,
  REPLY_RECOVERY_EDITS,
  verifyReplyRecoveryBundle,
};
