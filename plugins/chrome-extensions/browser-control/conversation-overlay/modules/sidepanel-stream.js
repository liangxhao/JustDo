const liveStatuses = new Set(['inProgress', 'running', 'streaming', 'unknown', 'waiting', 'preparing']);
const liveStages = new Set(['starting', 'sending', 'preparing-workspace', 'starting-model', 'waiting-model',
  'memory-flushing', 'receiving-model', 'thinking', 'responding', 'preparing-tool', 'generating-tool-input',
  'running-tool', 'compacting', 'retrying', 'checking', 'stopping']);

export function isChromeQuestionTool(item) {
  return item.toolName === 'ask_user_question' || item.toolName === 'ask_user' || !!item.questionResult;
}

export function isOmittedChromeDeliveryText(item) {
  return item.display?.kind === 'delivery-only' && !item.rawMessage?.delivery?.mediaUrls?.length;
}

export function hasChromeProcessFoldText(item) {
  return typeof item.text === 'string' && !!item.text.trim() &&
    !item.display?.keepVisible && !item.display?.nativeFailure &&
    !['error', 'aborted'].includes(item.display?.stopReason) &&
    !item.rawMessage?.delivery?.mediaUrls?.length;
}

function canFold(entry) {
  const item = entry.item ?? entry;
  if (entry.display?.keepVisible || item.display?.keepVisible || liveStatuses.has(item.status)) return false;
  if (entry.role === 'assistant') return hasChromeProcessFoldText(entry);
  return ['process', 'compaction', 'todo-progress', 'question-presentation'].includes(entry.role) &&
    !entry.items?.some(process => liveStatuses.has(process.status) || process.display?.keepVisible);
}

function isBoundary(entry) {
  return entry.role === 'phase-boundary' || (entry.role === 'user' && !entry.pendingInput);
}

/** Group settled work only within its visible turn and phase. */
export function foldChromeExtensionEntries(entries, { protectTrailingTurn = false } = {}) {
  const result = [];
  let group = [];
  function flush(protectedGroup) {
    if (protectedGroup) {
      result.push(...group);
      group = [];
      return;
    }
    const final = group.findLastIndex(entry => entry.role === 'assistant' && canFold(entry));
    for (let index = 0; index < group.length;) {
      const entry = group[index];
      const withoutAnswer = final < 0 &&
        ['process', 'question-presentation'].includes(entry.role) &&
        group.some(row => row.role === 'question-presentation');
      if (!canFold(entry) || (index >= final && !withoutAnswer)) {
        result.push(entry);
        index++;
        continue;
      }
      const through = withoutAnswer ? group.length : final;
      let end = index + 1;
      while (end < through && canFold(group[end]) &&
        (!withoutAnswer || ['process', 'question-presentation'].includes(group[end].role))) end++;
      const items = group.slice(index, end);
      result.push({ role: 'completed-process', key: 'completed-process:' + items.at(-1).key, items });
      index = end;
    }
    group = [];
  }
  for (const entry of entries) {
    if (isBoundary(entry)) {
      flush(false);
      result.push(entry);
    } else group.push(entry);
  }
  flush(protectTrailingTurn);
  return result;
}

export class ChromeExtensionStream {
  #display;
  #inputs = new Map();
  #activity;
  #run;
  #sequence = -1;

  constructor(threadId) {
    this.#display = { id: threadId, turns: [] };
  }

  bindRun(runId, startedAt = Date.now(), retryAttempt = 0) {
    if (!runId || this.#run?.id === runId) return false;
    if (this.#run && retryAttempt <= this.#run.retryAttempt) return false;
    this.#run = { id: runId, retryAttempt, startedAt };
    this.#sequence = -1;
    this.#activity = { stage: 'starting', startedAt };
    return true;
  }

  start(text, rawMessage, submissionId, startedAt = Date.now()) {
    if (!submissionId || this.#inputs.has(submissionId)) return;
    this.#inputs.set(submissionId, { text, rawMessage, startedAt, id: submissionId });
    if (this.#inputs.size > 16) this.#inputs.delete(this.#inputs.keys().next().value);
    this.#activity = { stage: 'sending', startedAt };
  }

  identifyInput(submissionId, turnId) {
    const input = this.#inputs.get(submissionId);
    if (!input || !turnId || input.id === turnId) return false;
    input.id = turnId;
    this.#reconcileInputs();
    return true;
  }

  finishSubmission(submissionId, nativeRunId) {
    const input = this.#inputs.get(submissionId);
    if (input && nativeRunId) {
      input.nativeRunId = nativeRunId;
      this.#reconcileInputs();
    }
    return this.bindRun(nativeRunId, input?.startedAt);
  }

  cancelStart(submissionId) {
    this.#inputs.delete(submissionId);
    if (!this.#run) this.#activity = undefined;
  }

  setHistory(display) {
    if (display?.id !== this.#display.id || !Array.isArray(display.turns)) return;
    this.#display = display;
    this.#reconcileInputs();
    if (!display.activity && ['compacting', 'retrying'].includes(this.#activity?.stage)) this.#activity = undefined;
    this.setActivity(display.activity);
  }

  setActivity(activity) {
    if (!activity || !liveStages.has(activity.stage)) return;
    this.#activity = {
      ...activity,
      startedAt: Number.isFinite(activity.startedAt) ? activity.startedAt :
        this.#run?.startedAt ?? this.#activity?.startedAt ?? Date.now(),
    };
  }

  #reconcileInputs() {
    for (const [submissionId, input] of this.#inputs) {
      if (this.#display.turns.some(turn => turn.items?.some(item => item.type === 'userMessage' &&
        (item.id === input.id || turn.id === input.id || (input.nativeRunId &&
          (item.id === input.nativeRunId || item.display?.sourceId === input.nativeRunId)))))) {
        this.#inputs.delete(submissionId);
      }
    }
  }

  accept(value) {
    if (value?.threadId !== this.#display.id || !value.event?.runId ||
      value.event.runId !== this.#run?.id || value.display?.id !== this.#display.id) return false;
    if (Number.isSafeInteger(value.sequence)) {
      if (value.sequence <= this.#sequence) return false;
      this.#sequence = value.sequence;
    }
    for (const input of this.#inputs.values()) {
      if (input.id === value.turnId) input.nativeRunId = value.event.runId;
    }
    this.setHistory(value.display);
    const item = value.display.turns?.at(-1)?.items?.at(-1);
    const fallback = item?.type === 'reasoning' ? 'thinking' : item?.type === 'agentMessage' ? 'responding' :
      item?.type === 'toolCall' && liveStatuses.has(item.status) ? 'running-tool' : 'waiting-model';
    this.setActivity(value.activity ?? value.display.activity ?? {
      stage: fallback,
      lastAgentEventAt: Date.now(),
      ...(fallback === 'running-tool' && { progress: { name: item.toolName } }),
    });
    return true;
  }

  project() {
    return {
      ...this.#display,
      activity: this.#activity,
      turns: [...this.#display.turns, ...[...this.#inputs.values()].map(input => ({
        id: input.id,
        items: [{
          id: input.id,
          type: 'userMessage',
          content: [{ type: 'text', text: input.text }],
          rawMessage: input.rawMessage,
          display: { timestampMs: input.startedAt },
        }],
      }))],
    };
  }

  markFailed(nativeRunId) {
    if (!nativeRunId || this.#run?.id === nativeRunId) this.finish();
  }

  finishCompleted() {
    this.finish();
  }

  finish() {
    this.#run = undefined;
    this.#activity = undefined;
    this.#sequence = -1;
  }
}
