import { MAX_LANGUAGE_MODEL_ID, MAX_LANGUAGE_MODELS } from '../../shared/providers/language-models.js';
import type { ProbeInput, ProbeResult } from '../../shared/providers/model-probe.js';
import { applyModelRequestOptions, type ModelExecution } from '../../shared/providers/model-execution.js';

// Only send a fixed, user-initiated test. Never return the provider body or headers to the UI.
export async function probeConnection(action: ProbeInput['action'], baseURL: string, model: string,
  apiKey?: string, headers?: Record<string, string>, fetcher: typeof fetch = fetch, execution?: ModelExecution): Promise<ProbeResult> {
  const list = action === 'list';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const payload = { model, stream: true, messages: [{ role: 'user', content: 'Reply OK.' }] };
    const response = await fetcher(baseURL + (list ? '/models' : '/chat/completions'), {
      method: list ? 'GET' : 'POST', redirect: 'error', signal: controller.signal,
      headers: { ...headers, ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        ...(!list && { 'Content-Type': 'application/json' }) },
      body: list ? undefined : JSON.stringify(execution ? applyModelRequestOptions(payload, execution) : payload),
    });
    if ([401, 403].includes(response.status)) return { error: 'auth' };
    if (response.status === 429) return { error: 'limit' };
    if (!response.ok || !response.body) return { error: 'unsupported' };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 1024 * 1024) return { error: 'unsupported' };
      buffer += decoder.decode(value, { stream: true });
      if (list) continue;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:') || !line.slice(5).trim()) continue;
        if (line.slice(5).trim() === '[DONE]') return { error: 'unsupported' };
        const delta = JSON.parse(line.slice(5)).choices?.[0]?.delta;
        if ([delta?.content, delta?.reasoning_content, delta?.reasoning].some(s => typeof s === 'string' && s.length))
          return { models: [] };
      }
    }
    if (!list) return { error: 'unsupported' };
    const entries = JSON.parse(buffer + decoder.decode()).data;
    if (!Array.isArray(entries)) return { error: 'unsupported' };
    const ids = new Set<string>();
    for (const entry of entries) {
      const id = entry?.id;
      if (typeof id === 'string' && id.trim() && id.length <= MAX_LANGUAGE_MODEL_ID && !/[\p{Cc}\p{Cf}]/u.test(id)) ids.add(id.trim());
      if (ids.size >= MAX_LANGUAGE_MODELS) break;
    }
    return ids.size ? { models: Array.from(ids).sort() } : { error: 'unsupported' };
  } catch (error) {
    return { error: error instanceof SyntaxError ? 'unsupported' : 'network' };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
