const MAX_PREAMBLE_BYTES = 32 * 1024;

const isModelRecoveryRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => isModelRecoveryRecord(value) && Object.keys(value).every(key => keys.includes(key));
const emptyArray = value => Array.isArray(value) && value.length === 0;
const emptyText = value => value == null || value === '';

export const emptyResponsePolicy = {
  reason: 'empty_response',
  // Gemini needs the guarded fetch opt-in. Vertex acquires its transport with native authentication.
  requiresManagedTransport: (api, canRetry) => canRetry && api === 'google-generative-ai',
  prepare(request, canRetry) {
    if (!canRetry) return;
    return (response, { onActivity, signal }) => inspectEmptyResponse(response, request.protocol, onActivity, signal);
  },
};

function completionFrame(data) {
  if (!only(data, ['id', 'object', 'created', 'model', 'service_tier', 'system_fingerprint', 'usage', 'choices', 'obfuscation']) ||
      (data.object != null && data.object !== 'chat.completion.chunk') ||
      (data.obfuscation != null && typeof data.obfuscation !== 'string') ||
      (!Array.isArray(data.choices) && data.usage == null)) return;
  for (const choice of data.choices ?? []) {
    if (!only(choice, ['index', 'delta', 'finish_reason', 'logprobs']) || choice.logprobs != null ||
        (choice.finish_reason != null && choice.finish_reason !== 'stop')) return;
    const delta = choice.delta ?? {};
    if (!only(delta, ['role', 'content', 'reasoning_content', 'reasoning', 'refusal', 'tool_calls', 'function_call']) ||
        (delta.role != null && delta.role !== 'assistant') ||
        ![delta.content, delta.reasoning_content, delta.reasoning, delta.refusal].every(emptyText) ||
        (delta.tool_calls != null && !emptyArray(delta.tool_calls)) || delta.function_call != null) return;
  }
  return true;
}

function responsesFrame(data) {
  if (!only(data, ['type', 'sequence_number', 'response']) ||
      !['response.created', 'response.in_progress', 'response.completed'].includes(data.type)) return;
  const response = data.response;
  if (!only(response, ['id', 'object', 'created_at', 'completed_at', 'status', 'output', 'usage', 'error', 'incomplete_details',
    'model', 'service_tier', 'store', 'background', 'previous_response_id', 'conversation', 'instructions',
    'max_output_tokens', 'max_tool_calls', 'parallel_tool_calls', 'reasoning', 'safety_identifier', 'temperature', 'text',
    'tool_choice', 'tools', 'top_logprobs', 'top_p', 'truncation', 'user', 'metadata', 'prompt',
    'prompt_cache_key', 'prompt_cache_retention']) || !emptyArray(response.output) ||
      response.error != null || response.incomplete_details != null ||
      response.previous_response_id != null || response.conversation != null || response.background === true ||
      response.store === true) return;
  if (data.type === 'response.completed') return response.status === 'completed' && 'terminal';
  return response.status === 'in_progress' || response.status === 'queued';
}

function anthropicFrame(data) {
  if (data.type === 'ping' && only(data, ['type'])) return true;
  if (data.type === 'message_start' && only(data, ['type', 'message'])) {
    const message = data.message;
    if (only(message, ['id', 'type', 'role', 'model', 'content', 'stop_reason', 'stop_sequence', 'usage']) &&
        message.role === 'assistant' && emptyArray(message.content) && message.stop_reason == null &&
        message.stop_sequence == null) return true;
  }
  if (data.type === 'message_delta' && only(data, ['type', 'delta', 'usage']) &&
      only(data.delta, ['stop_reason', 'stop_sequence']) && data.delta.stop_reason === 'end_turn' &&
      data.delta.stop_sequence == null) return true;
  return data.type === 'message_stop' && only(data, ['type']);
}

function googleFrame(data) {
  if (!only(data, ['candidates', 'usageMetadata', 'modelVersion', 'responseId', 'createTime']) ||
      (!Array.isArray(data.candidates) && data.usageMetadata == null)) return;
  for (const candidate of data.candidates ?? []) {
    if (!only(candidate, ['content', 'finishReason', 'index']) ||
        (candidate.finishReason != null && candidate.finishReason !== 'STOP')) return;
    const content = candidate.content;
    if (content != null && (!only(content, ['parts', 'role']) ||
        (content.role != null && content.role !== 'model') ||
        (content.parts != null && !emptyArray(content.parts)))) return;
  }
  return true;
}

const classifyFrame = { completions: completionFrame, responses: responsesFrame, anthropic: anthropicFrame, google: googleFrame };

function readFrame(block, protocol, onFrame) {
  const openAi = protocol === 'completions' || protocol === 'responses';
  let event;
  const parts = [];
  for (const line of block.split(/\r\n|\r|\n/)) {
    if (!line || line.startsWith(':')) continue;
    // The OpenAI SSE decoder consumes event and data; id and retry carry no model output.
    if (openAi && /^(?:id|retry)(?::|$)/.test(line)) continue;
    if (line.startsWith('event:') && event === undefined) event = line.slice(6).trim();
    else if (line.startsWith('data:')) parts.push(line.slice(5).replace(/^ /, ''));
    else return;
  }
  if (!parts.length) return event === undefined;
  const body = parts.join('\n');
  if (protocol === 'completions' && body === '[DONE]') return 'terminal';
  const defaultEvent = event === undefined || event === 'message';
  try {
    const data = JSON.parse(body);
    if (!isModelRecoveryRecord(data) || (!defaultEvent && event !== data.type)) return;
    const frame = classifyFrame[protocol](data);
    if (frame) onFrame?.(data);
    return frame;
  } catch {
    return;
  }
}

function reportPreambleActivity(protocol, onActivity) {
  if (!onActivity) return;
  if (protocol !== 'completions') return () => onActivity(true);
  const tokenHighWater = [0, 0, 0, 0];
  return data => {
    const usage = data.usage;
    const tokens = [usage?.prompt_tokens, usage?.completion_tokens, usage?.total_tokens,
      usage?.completion_tokens_details?.reasoning_tokens];
    let progress = Boolean(data.choices?.[0]?.finish_reason);
    tokens.forEach((value, index) => {
      if (Number.isFinite(value) && value > tokenHighWater[index]) {
        tokenHighWater[index] = value;
        progress = true;
      }
    });
    onActivity(progress);
  };
}

function replayPrefetchedBody(response, reader, chunks, end, failure) {
  let cursor = 0;
  const body = new ReadableStream({
    async pull(controller) {
      if (cursor < chunks.length) {
        controller.enqueue(chunks[cursor]);
        chunks[cursor++] = undefined;
        return;
      }
      if (failure) {
        controller.error(failure.error);
        return;
      }
      if (end) {
        controller.close();
        return;
      }
      try {
        const next = await reader.read();
        if (next.done) {
          reader.releaseLock();
          controller.close();
        } else controller.enqueue(next.value);
      } catch (error) {
        reader.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      if (!end && !failure) {
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
        }
      }
    },
  }, { highWaterMark: 0 });
  return new Response(body, response);
}

async function inspectEmptyResponse(response, protocol, onActivity, signal) {
  if (!response.body) return { response, evidence: 'empty_body' };
  signal?.throwIfAborted();
  const reader = response.body.getReader();
  const cancelOnAbort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancelOnAbort, { once: true });
  try {
    return await inspectPreamble(response, reader, protocol, onActivity, signal);
  } finally {
    signal?.removeEventListener('abort', cancelOnAbort);
    if (signal?.aborted) reader.releaseLock();
  }
}

async function inspectPreamble(response, reader, protocol, onActivity, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const onFrame = reportPreambleActivity(protocol, onActivity);
  const chunks = [];
  let bytes = 0;
  let pending = '';
  let commentLine;
  for (;;) {
    let next;
    try {
      next = await reader.read();
    } catch (error) {
      signal?.throwIfAborted();
      reader.releaseLock();
      return { response: replayPrefetchedBody(response, reader, chunks, false, { error }) };
    }
    signal?.throwIfAborted();
    if (next.done) {
      reader.releaseLock();
      let clean = false;
      try {
        const tail = pending + decoder.decode();
        // The locked OpenAI SSE decoder flushes a complete final frame at EOF.
        clean = tail.trim() === '' || ((protocol === 'completions' || protocol === 'responses') &&
          Boolean(readFrame(tail, protocol)));
      } catch { /* Invalid UTF-8 retains its native interpretation. */ }
      return {
        response: replayPrefetchedBody(response, reader, chunks, true),
        evidence: clean ? (bytes === 0 ? 'empty_body' : 'metadata_only') : undefined,
      };
    }
    if (next.value.byteLength === 0) continue;
    chunks.push(next.value);
    bytes += next.value.byteLength;
    if (bytes > MAX_PREAMBLE_BYTES) break;
    try {
      const decoded = decoder.decode(next.value, { stream: true });
      if (onActivity) for (const char of decoded) {
        if (char === '\r' || char === '\n') {
          if (commentLine) onActivity(false);
          commentLine = undefined;
        } else commentLine ??= char === ':';
      }
      pending += decoded;
    } catch {
      break;
    }
    let boundary;
    while ((boundary = /(?:\r\n|\r(?!\n)|\n){2}/.exec(pending))) {
      const frame = readFrame(pending.slice(0, boundary.index), protocol, onFrame);
      if (!frame) break;
      // The Completions and Responses decoders stop at this frame, even if the same chunk has more data.
      if (frame === 'terminal') {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
        return { response: replayPrefetchedBody(response, reader, chunks, true), evidence: 'terminal_frame' };
      }
      pending = pending.slice(boundary.index + boundary[0].length);
    }
    if (boundary) break;
  }
  return { response: replayPrefetchedBody(response, reader, chunks, false) };
}
