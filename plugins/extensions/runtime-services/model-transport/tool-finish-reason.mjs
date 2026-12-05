// Match the locked Completions tool argument buffer. Exceeding it passes the original stream through.
const TOOL_FINISH_BUFFER_LIMIT = 256_000;
const TOOL_FINISH_CONTROL = '\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n';
const isFinishReasonObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnlyToolFinishFields = (value, fields) => Object.keys(value).every(key => fields.includes(key));

export const toolFinishReasonPolicy = {
  reason: 'tool_finish_reason',
  prepare(request) {
    if (request.protocol !== 'completions') return;
    const names = readToolFinishReasonNames(request, request.tools);
    if (!names?.size) return;
    return (response, { onActivity, corrected }) => ({
      response: correctToolFinishReason(response, names, onActivity, corrected),
    });
  },
};

function readToolFinishReasonNames(payload, tools) {
  if ((payload.n != null && payload.n !== 1) || !tools.length) return;
  const names = new Set(tools.map(tool => tool.function?.name).filter(name => typeof name === 'string' && name.trim()));
  const choice = payload.tool_choice;
  if (choice == null || choice === 'auto' || choice === 'required') return names;
  if (choice.type === 'function' && names.has(choice.function?.name)) return new Set([choice.function.name]);
}

function readToolFinishEventEnd(bytes, start) {
  for (let i = start; i < bytes.length - 1; i += 1) {
    if (bytes[i] !== 10 && bytes[i] !== 13) continue;
    const next = bytes[i] === 13 && bytes[i + 1] === 10 ? i + 2 : i + 1;
    if (bytes[next] === 10) return next + 1;
    if (bytes[next] === 13) return bytes[next + 1] === 10 ? next + 2 : next + 1;
  }
  return -1;
}

function readLeadingToolFinishComments(bytes, start) {
  let cursor = start;
  let line = start;
  for (;;) {
    while (bytes[line] === 10 || bytes[line] === 13) line += 1;
    if (bytes[line] !== 58) break;
    let end = line + 1;
    while (end < bytes.length && bytes[end] !== 10 && bytes[end] !== 13) end += 1;
    if (end === bytes.length) break;
    cursor = bytes[end] === 13 && bytes[end + 1] === 10 ? end + 2 : end + 1;
    line = cursor;
  }
  return cursor;
}

function readToolFinishEvent(text) {
  const parts = [];
  let event;
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    if (line === 'event' || line.startsWith('event:')) event = line.slice(6).replace(/^ /, '');
    if (line !== 'data' && !line.startsWith('data:')) continue;
    const offset = line.length < 5 ? line.length : line[5] === ' ' ? 6 : 5;
    parts.push({ value: line.slice(offset), offset: match.index + offset });
  }
  if (!parts.length) return event ? undefined : { kind: 'heartbeat' };
  const body = parts.map(part => part.value).join('\n');
  if (body === '[DONE]' && (event == null || ['', 'message', 'done'].includes(event))) return { kind: 'done' };
  if (event !== undefined && event !== '' && event !== 'message') return;
  const data = JSON.parse(body);
  if (!isFinishReasonObject(data) || data.error != null ||
      (data.object != null && data.object !== 'chat.completion.chunk')) return;
  const standard = hasOnlyToolFinishFields(data, ['id', 'object', 'created', 'model', 'choices', 'usage',
    'service_tier', 'system_fingerprint', 'obfuscation']);
  if (data.usage != null && (data.choices == null || (Array.isArray(data.choices) && !data.choices.length))) {
    return { kind: 'usage', standard };
  }
  if (!Array.isArray(data.choices) || data.choices.length !== 1 || !isFinishReasonObject(data.choices[0]) ||
      (data.choices[0].index != null && data.choices[0].index !== 0)) return;
  const choice = data.choices[0];
  return {
    kind: 'choice', choice, parts, body, hasUsage: data.usage != null,
    standard: standard && choice.logprobs == null &&
      hasOnlyToolFinishFields(choice, ['index', 'delta', 'finish_reason', 'logprobs']),
  };
}

function rewriteToolFinishEvent(text, { body, parts }) {
  const field = /"finish_reason"\s*:\s*"stop"/g;
  const match = field.exec(body);
  if (!match || field.exec(body)) return;
  const start = match.index + match[0].length - '"stop"'.length;
  const end = start + '"stop"'.length;
  const replacement = '"tool_calls"';
  // A matching token in an unrelated object must never be rewritten.
  if (JSON.parse(body.slice(0, start) + replacement + body.slice(end)).choices[0].finish_reason !== 'tool_calls') return;
  let offset = start;
  for (const part of parts) {
    if (offset < part.value.length) {
      const at = part.offset + offset;
      return Buffer.from(text.slice(0, at) + replacement + text.slice(at + end - start));
    }
    offset -= part.value.length + 1;
  }
}

function hasToolFinishChoicePayload(choice) {
  return choice.message != null || choice.logprobs != null ||
    (choice.delta != null && (!isFinishReasonObject(choice.delta) || Object.keys(choice.delta).length > 0));
}

function readToolFinishVisibleText(content) {
  if (content == null) return false;
  if (typeof content === 'string') return Boolean(content.trim());
  const parts = Array.isArray(content) ? content : [content];
  let visible = false;
  for (const part of parts) {
    if (typeof part === 'string') {
      visible ||= Boolean(part.trim());
    } else {
      if (!isFinishReasonObject(part) || typeof part.type !== 'string' ||
          !['text', 'output_text'].includes(part.type.toLowerCase()) ||
          typeof part.text !== 'string' || part.refusal != null) return;
      visible ||= Boolean(part.text.trim());
    }
  }
  return visible;
}

function createToolFinishEvidence(names) {
  const calls = new Map();
  let retainedBytes = 0;
  let sawText = false;
  let canDelegateMalformed = true;
  return {
    observe({ kind, choice, standard }) {
      canDelegateMalformed &&= standard;
      if (kind === 'usage') return true;
      const delta = choice.delta ?? choice.message ?? {};
      if (!isFinishReasonObject(delta) || (delta.role != null && delta.role !== 'assistant') ||
          (delta.refusal != null && delta.refusal !== '') || delta.function_call != null) return false;
      const visible = readToolFinishVisibleText(delta.content);
      if (visible === undefined) return false;
      sawText ||= visible;
      // Native textual markers can buffer pre-tool content and publish it as final text instead.
      canDelegateMalformed &&= (delta.content == null || (typeof delta.content === 'string' && !delta.content.includes('<'))) &&
        hasOnlyToolFinishFields(delta, ['role', 'content', 'refusal', 'tool_calls']) &&
        (!visible || (calls.size === 0 && !delta.tool_calls?.length));
      if (delta.tool_calls == null) return true;
      if (!Array.isArray(delta.tool_calls)) return false;
      for (const call of delta.tool_calls) {
        if (!isFinishReasonObject(call) || !Number.isSafeInteger(call.index) || call.index < 0 ||
            (call.type != null && call.type !== 'function') || (call.id != null && typeof call.id !== 'string') ||
            (call.function != null && !isFinishReasonObject(call.function))) return false;
        const previous = calls.get(call.index);
        const entry = previous ?? { id: '', name: '', args: '' };
        const { name, arguments: args } = call.function ?? {};
        if ((call.id && entry.id && call.id !== entry.id) ||
            (name != null && (typeof name !== 'string' || (entry.name && name && name !== entry.name))) ||
            (args != null && typeof args !== 'string')) return false;
        canDelegateMalformed &&= hasOnlyToolFinishFields(call, ['index', 'id', 'type', 'function']) &&
          (!call.function || hasOnlyToolFinishFields(call.function, ['name', 'arguments']));
        if (!previous) retainedBytes += 32;
        if (call.id && !entry.id) retainedBytes += Buffer.byteLength(call.id);
        if (name && !entry.name) retainedBytes += Buffer.byteLength(name);
        if (args) retainedBytes += Buffer.byteLength(args);
        if (retainedBytes > TOOL_FINISH_BUFFER_LIMIT) return false;
        if (call.id) entry.id = call.id;
        if (name) entry.name = name;
        if (args) entry.args += args;
        calls.set(call.index, entry);
      }
      return true;
    },
    finish() {
      if (!sawText || !calls.size) return;
      const ids = new Set();
      let malformed = false;
      for (const call of calls.values()) {
        if (!call.id.trim() || ids.has(call.id) || !names.has(call.name) || !call.args.trim()) return;
        ids.add(call.id);
        try {
          if (isFinishReasonObject(JSON.parse(call.args))) continue;
        } catch { /* The native decoder owns malformed argument validation and feedback. */ }
        // The locked native parser normalizes unsafe integer literals before parsing.
        if (!canDelegateMalformed || /\d{16}/.test(call.args)) return;
        malformed = true;
      }
      return malformed ? 'native_validation' : 'tool_calls';
    },
  };
}

/** Confirm the finish reason while preserving live content and leaving argument validation to OpenClaw. */
function correctToolFinishReason(response, names, onActivity, onCorrected) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let evidence = createToolFinishEvidence(names);
  let pending = Buffer.alloc(0);
  let terminal;
  const tail = [];
  let heldBytes = 0;
  const output = [];
  let outputIndex = 0;
  let end;
  let cancelled = false;

  const release = confirmation => {
    if (terminal) {
      const confirmed = confirmation === 'done' || (confirmation === 'eof' && terminal.batch === 'tool_calls');
      if (terminal.eager) {
        if (confirmed) output.push(Buffer.from(TOOL_FINISH_CONTROL));
      } else output.push(confirmed ? terminal.corrected : terminal.original);
      for (const chunk of tail) output.push(chunk);
      if (confirmed) onCorrected();
      terminal = undefined;
      tail.length = 0;
    }
    evidence = undefined;
  };

  const forward = frame => {
    if (evidence && frame.byteLength + heldBytes <= TOOL_FINISH_BUFFER_LIMIT) {
      try {
        const text = decoder.decode(frame);
        const event = readToolFinishEvent(text);
        if (event?.kind === 'done') release('done');
        else if ((event?.kind === 'usage' || event?.kind === 'heartbeat' ||
            (terminal && event?.kind === 'choice' && event.choice.finish_reason == null && !hasToolFinishChoicePayload(event.choice))) &&
            (terminal?.batch !== 'native_validation' || event.kind === 'heartbeat' || event.standard)) {
          if (terminal && !terminal.eager) {
            tail.push(frame);
            heldBytes += frame.byteLength;
            return;
          }
          if (!terminal && event.kind === 'usage') evidence.observe(event);
          output.push(frame);
          return;
        } else if (!terminal && event?.kind === 'choice' && evidence.observe(event)) {
          const reason = event.choice.finish_reason;
          if (reason == null) {
            output.push(frame);
            return;
          }
          const batch = reason === 'stop' && evidence.finish();
          const corrected = batch && rewriteToolFinishEvent(text, event);
          if (corrected) {
            const eager = event.hasUsage || hasToolFinishChoicePayload(event.choice);
            // An additional reason-only event lets the native decoder observe this delta immediately.
            if (eager) {
              terminal = { eager, batch };
              output.push(frame);
            } else {
              terminal = { original: frame, corrected, eager, batch };
              heldBytes = frame.byteLength;
            }
            onActivity?.(true);
            return;
          }
        }
      } catch { /* Malformed responses retain the native decoder's behavior. */ }
    }
    release();
    output.push(frame);
  };

  const processChunk = chunk => {
    if (!evidence) {
      output.push(chunk);
      return;
    }
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const data = pending.length ? Buffer.concat([pending, bytes]) : bytes;
    let cursor = 0;
    let boundary = readToolFinishEventEnd(data, Math.max(0, pending.length - 3));
    while (evidence && boundary !== -1) {
      forward(data.subarray(cursor, boundary));
      cursor = boundary;
      boundary = readToolFinishEventEnd(data, cursor);
    }
    const commentEnd = evidence ? readLeadingToolFinishComments(data, cursor) : cursor;
    if (commentEnd > cursor) {
      if (terminal && !terminal.eager && heldBytes + commentEnd - cursor <= TOOL_FINISH_BUFFER_LIMIT) {
        tail.push(data.subarray(cursor, commentEnd));
        heldBytes += commentEnd - cursor;
        onActivity?.(false);
      } else {
        if (terminal && !terminal.eager) release();
        else if (terminal) onActivity?.(false);
        output.push(data.subarray(cursor, commentEnd));
      }
      cursor = commentEnd;
    }
    pending = evidence && data.length - cursor + heldBytes <= TOOL_FINISH_BUFFER_LIMIT ? data.subarray(cursor) : Buffer.alloc(0);
    if (pending.length === 0 && cursor < data.length) {
      release();
      output.push(data.subarray(cursor));
    }
  };

  const body = new ReadableStream({
    async pull(controller) {
      while (!end && outputIndex === output.length) {
        output.length = 0;
        outputIndex = 0;
        let next;
        try { next = await reader.read(); } catch (error) {
          if (cancelled) return;
          reader.releaseLock();
          release();
          if (pending.length) output.push(pending);
          end = { error };
          break;
        }
        if (cancelled) return;
        if (next.done) {
          reader.releaseLock();
          if (pending.length) forward(pending);
          release('eof');
          end = {};
        } else processChunk(next.value);
      }
      if (outputIndex < output.length) {
        controller.enqueue(output[outputIndex]);
        output[outputIndex++] = undefined;
      } else if ('error' in end) controller.error(end.error);
      else controller.close();
    },
    async cancel(reason) {
      cancelled = true;
      if (end) return;
      try { await reader.cancel(reason); } finally { reader.releaseLock(); }
    },
  }, { highWaterMark: 0 });
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
