import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: `export { connectSpeech } from './src/main/speech.ts';
      export { Channel } from './src/protocol.ts';
      export { safeStorage } from 'electron';`,
    resolveDir: dirname(import.meta.dirname),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{ name: 'speech-secure-storage', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    builder.onLoad({ filter: /./, namespace: 'test' }, () => ({ contents: `
      import { randomUUID } from 'node:crypto';
      const values = new Map();
      export const safeStorage = {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'test',
        encryptString(value) {
          const id = randomUUID();
          values.set(id, value);
          return Buffer.from(id);
        },
        decryptString(bytes) { return values.get(bytes.toString()); },
      };`,
    }));
  } }],
});

const { connectSpeech, Channel, safeStorage } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

function fixture(t, fetcher) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'speech-catalog-'));
  t.after(() => scratch.remove());
  function connect() {
    const handlers = new Map();
    const contents = new EventEmitter();
    contents.session = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} };
    connectSpeech(contents, 'file:///renderer.html', scratch.path, (channel, handle) => handlers.set(channel, handle), fetcher);
    t.after(() => contents.emit('destroyed'));
    return (channel, action) => handlers.get(channel)(action);
  }
  return { connect, file: join(scratch.path, 'speech.json') };
}

function editProvider(invoke, kind, provider) {
  return invoke(Channel.SpeechCatalog, { type: 'save-provider', kind, provider });
}

test('current speech settings survive catalog migration with their credentials scoped to the original URL', async t => {
  const requests = [];
  const { connect, file } = fixture(t, (url, init) => {
    requests.push({ url, authorization: init.headers.get('Authorization') });
    return new globalThis.Response('audio', { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const secret = 'speech-key-from-legacy-settings';
  const legacy = JSON.stringify({ output: {
    baseURL: 'https://speech.invalid/gateway/v1/', model: 'speech', voice: 'voice-a',
    encrypted: safeStorage.encryptString(secret).toString('base64'),
  } });
  writeFileSync(file, legacy);
  const invoke = connect();
  const { providers, routing, settings } = await invoke(Channel.SpeechCatalog);
  assert.equal(routing.output.enabled, true);
  assert.equal(settings.output.voice, 'voice-a');
  assert.equal(readFileSync(file, 'utf8'), legacy);
  const [provider] = providers.output;
  assert.equal(provider.hasKey, true);
  assert.equal('encrypted' in provider, false);
  await invoke(Channel.Synthesize, 'hello');
  assert.deepEqual(requests.pop(), { url: 'https://speech.invalid/gateway/v1/audio/speech', authorization: 'Bearer ' + secret });

  const same = await editProvider(invoke, 'output', { ...provider, baseURL: provider.baseURL + '/audio/speech/' });
  assert.equal(same.providers.output[0].hasKey, true);
  assert.equal(readFileSync(file, 'utf8').includes(secret), false);
  const reopened = connect();
  assert.deepEqual(await reopened(Channel.SpeechCatalog), same);

  const updated = await editProvider(reopened, 'output', { ...provider, baseURL: provider.baseURL + '/other' });
  assert.equal(updated.settings.output.hasKey, false);
  await reopened(Channel.Synthesize, 'hello');
  assert.deepEqual(requests.pop(), { url: 'https://speech.invalid/gateway/v1/other/audio/speech', authorization: null });
});

test('a damaged speech catalog remains on disk when configuration is read or saved', async t => {
  const { connect, file } = fixture(t);
  const damaged = '{"version":';
  writeFileSync(file, damaged);
  const invoke = connect();
  await assert.rejects(invoke(Channel.SpeechCatalog), /could not be read/);
  await assert.rejects(editProvider(invoke, 'input', {}), /could not be read/);
  assert.equal(readFileSync(file, 'utf8'), damaged);
  await assert.rejects(invoke(Channel.Synthesize, 'test'), /Speech not ready/);
  writeFileSync(file, '{}');
  assert.deepEqual((await invoke(Channel.SpeechCatalog)).providers, { input: [], output: [] });
});

test('route changes validate choices and cancel only the affected active request', async t => {
  const requests = [];
  const { connect, file } = fixture(t, (_url, init) => {
    const pending = Promise.withResolvers();
    requests.push({ init, complete: pending.resolve });
    return pending.promise;
  });
  const invoke = connect();
  const provider = { id: 'server', name: 'Server', baseURL: 'https://speech.invalid/v1' };
  const stt = { id: 'transcription', name: 'Transcription', model: 'asr', voices: [] };
  const voices = [{ id: 'a', name: 'Voice A' }, { id: 'b', name: 'Voice B' }];
  const tts = { id: 'read-aloud', name: 'Read aloud', model: 'tts', voices };
  const [, catalog] = await Promise.all([
    editProvider(invoke, 'input', { ...provider, models: [stt] }),
    editProvider(invoke, 'output', { ...provider, models: [tts] }),
  ]);
  const apply = routing => invoke(Channel.SpeechCatalog, { type: 'route', routing });
  const routing = {
    ...catalog.routing, inputLanguage: 'zh',
    input: { enabled: true, providerId: provider.id, modelId: stt.id },
    output: { enabled: true, providerId: provider.id, modelId: tts.id, voice: 'a' },
  };
  await apply(routing);
  const committed = readFileSync(file, 'utf8');
  await assert.rejects(apply({ ...routing, output: { ...routing.output, voice: 'unknown' } }), /Invalid speech selection/);
  assert.equal(readFileSync(file, 'utf8'), committed);

  const wav = new ArrayBuffer(46);
  Buffer.from(wav).write('RIFF', 0);
  Buffer.from(wav).write('WAVE', 8);
  const input = invoke(Channel.Transcribe, wav);
  const stale = invoke(Channel.Synthesize, 'first speech');
  const [recognition, oldSpeech] = requests;
  assert.equal(recognition.init.body.get('language'), 'zh');
  const update = await editProvider(invoke, 'output', { ...provider, models: [{ ...tts, voices: [voices[1]] }] });
  assert.equal(update.routing.output.voice, undefined);
  assert.equal(update.routing.output.enabled, false);
  assert.equal(recognition.init.signal.aborted, false);
  assert.equal(oldSpeech.init.signal.aborted, true);

  await apply({ ...update.routing, output: { ...update.routing.output, enabled: true, voice: 'b' } });
  const playback = invoke(Channel.Synthesize, 'another speech');
  const newSpeech = requests[2];
  assert.equal(JSON.parse(newSpeech.init.body).voice, 'b');
  oldSpeech.complete(new globalThis.Response('late', { headers: { 'Content-Type': 'audio/mpeg' } }));
  assert.equal(await stale, undefined);
  newSpeech.complete(new globalThis.Response('current', { headers: { 'Content-Type': 'audio/mpeg' } }));
  recognition.complete(new globalThis.Response(JSON.stringify({ text: '语音测试' })));
  assert.equal((await playback).toString(), 'current');
  assert.equal(await input, '语音测试');

  const remaining = await invoke(Channel.SpeechCatalog, { type: 'remove-provider', kind: 'input', id: provider.id });
  assert.equal(remaining.routing.input.enabled, false);
  assert.equal(remaining.routing.input.providerId, undefined);
  assert.equal(remaining.settings.input, undefined);
  assert.equal(remaining.routing.output.enabled, true);
});
