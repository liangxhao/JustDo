import assert from 'node:assert/strict';
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http';
import { configureProxy, withApplicationProxy } from '../../src/host/providers/proxy.js';

const testOrigin = 'http://routing.invalid';

async function checkNative(mode: string, localOrigin: string) {
  const provider = new HttpFetchProvider({
    maxResponseBytes: 1024, maxBodyChars: 1024, timeoutMs: 5000, maxRedirects: 2, userAgent: 'routing-fixture',
  });
  const fetchNative = async (url: string, signal = AbortSignal.timeout(5000)) =>
    (await withApplicationProxy(signal, () => provider.fetch({ url }))).body.content;
  if (mode === 'manual') {
    assert.equal(await fetchNative(localOrigin + '/bypassed'), 'local');
    assert.equal(await fetchNative(testOrigin + '/manual'), 'first');
    return;
  }
  assert.equal(await fetchNative(testOrigin + '/redirect?initial=1'), 'second');
  await assert.rejects(fetchNative(testOrigin + '/unsupported'), {
    code: 'WEB_FETCH_NETWORK_ERROR',
  });
  // An imported Undici caller outside a scoped tool invocation retains its ordinary routing.
  assert.equal((await provider.fetch({ url: localOrigin + '/unscoped' })).body.content, 'local');

  const controller = new AbortController();
  function cancel(value: unknown) {
    if (value && typeof value === 'object' && 'cancelNativeRouting' in value) controller.abort();
  }
  process.on('message', cancel);
  try {
    // Keep the provider's own deadline alive to observe cancellation from the dispatch adapter.
    await assert.rejects(fetchNative(testOrigin + '/delayed', controller.signal), {
      code: 'WEB_FETCH_NETWORK_ERROR',
    });
  } finally {
    process.off('message', cancel);
  }
  assert.equal(await fetchNative(testOrigin + '/after-cancel'), 'first');
}

async function check() {
  await configureProxy();
  if (process.argv[2] === '--check-native') return checkNative(process.argv[3], process.argv[4]);
  const response = await fetch(testOrigin + '/chat?request=1#ignored');
  assert.equal(await response.text(), 'second');
}

void check().finally(() => process.disconnect());
