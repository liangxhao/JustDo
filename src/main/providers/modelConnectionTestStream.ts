import { createParser } from 'eventsource-parser';

import { isValidModelConnectionTestResponse } from '../../shared/network/modelConnectionTestResponse';

const MAX_PROBE_STREAM_BYTES = 256 * 1024;

export async function readModelConnectionTestStream(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return null;

  const result: { done: boolean; data: unknown } = { done: false, data: null };
  const parser = createParser({
    onEvent({ event, data }) {
      if (result.done) return;
      if (data.trim() === '[DONE]') {
        result.done = true;
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(data);
      } catch {
        // Raw frames can contain JSON-escaped credentials. Only parsed data crosses IPC.
        if (event === 'error') result.done = true;
        return;
      }

      if (payload && typeof payload === 'object' && 'error' in payload && payload.error) {
        result.data = payload;
      } else if (event === 'error') {
        result.data = { error: payload };
      } else if (isValidModelConnectionTestResponse(payload, true)) {
        result.data = payload;
      } else {
        return;
      }
      result.done = true;
    },
  });
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let bytesRead = 0;
  let lastByte: number | undefined;

  try {
    while (!result.done) {
      const chunk = await reader.read();
      if (chunk.done) {
        // The parser holds a trailing CR until it can distinguish CR from CRLF.
        if (lastByte === 0x0d) parser.feed('\n');
        break;
      }
      bytesRead += chunk.value.byteLength;
      if (bytesRead > MAX_PROBE_STREAM_BYTES) break;
      lastByte = chunk.value.at(-1) ?? lastByte;
      parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
    return result.data;
  } finally {
    void reader.cancel().catch((): void => undefined);
    reader.releaseLock();
  }
}
