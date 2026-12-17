import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

export async function verifySpeech({ run, click, check, capture }: Harness) {
  let audio: Buffer | undefined;
  let spoken: { voice: string; input: string; model: string } | undefined;
  let calls = 0;
  let credential = '';
  let language = '';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    calls++;
    if (req.url === '/v1/audio/transcriptions') {
      const offset = data.indexOf('RIFF');
      if (offset > 0 && data.includes('name="model"') && data.includes('recognizer')) {
        audio = data.subarray(offset, offset + data.readUInt32LE(offset + 4) + 8);
        language = /name="language"\r\n\r\n([a-z]+)/.exec(data.toString('latin1'))?.[1] ?? '';
      }
      res.end(JSON.stringify({ text: '语音测试' }));
    } else if (req.url === '/v1/audio/speech' && audio) {
      spoken = JSON.parse(data.toString());
      credential = req.headers.authorization ?? '';
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(audio);
    } else {
      res.writeHead(400);
      res.end();
    }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = 'http://127.0.0.1:' + address.port + '/v1';
    const initial = await run<string>("q('#prompt').value");
    assert.equal(await run("!!q('#dictate') || !!chat('.speak-button')"), false);
    async function press(selector: string) {
      await check('button available ' + selector, `q(${JSON.stringify(selector)})?.checkVisibility() && !q(${JSON.stringify(selector)}).disabled`);
      await click(selector);
    }
    await press('#nav-settings');
    await press('#settings-speech');
    await check('no model enables dictation by default', "q('#speech-input:disabled') && q('#speech-output:disabled')");
    await press('#speech-microphone-check');
    await check('local microphone check works without a model', "q('#speech-microphone-check[data-phase=recording]')");
    await delay(450);
    await press('#speech-microphone-check');
    await check('local recording available to play', "q('#speech-microphone-play') && q('[role=meter]')");
    await press('#speech-microphone-play');
    await check('local playback starts', "q('#speech-microphone-play[aria-pressed=true]')");
    await check('local playback finishes', "q('#speech-microphone-play[aria-pressed=false]')");
    assert.equal(calls, 0);

    async function addProvider(kind: 'input' | 'output', model: string) {
      await press('#manage-speech-' + kind);
      await check(kind + ' management opens matching category', "q('#speech-" + kind + "-model-tab[aria-selected=true]')");
      await press('#add-speech-provider');
      await run("input('#speech-provider-name', 'Local test')");
      await run("input('#speech-provider-url', " + JSON.stringify(url) + ")");
      if (kind === 'output') await run("input('#speech-provider-key', 'speech-test-credential')");
      await press('#add-speech-model');
      await run("input('#speech-model-id', " + JSON.stringify(model) + ")");
      await run("input('#speech-model-name', " + JSON.stringify('Local ' + model) + ")");
      if (kind === 'output') {
        await press('#add-speech-voice');
        await run("input('[data-speech-voice-id]', 'voice-A')");
        await run("input('[data-speech-voice-name]', 'Test voice')");
      }
      await press('#save-speech-model');
      await press('#save-speech-provider');
      await check(kind + ' catalog saved', "q('[data-speech-model-id]') && q('#save-speech-provider:disabled[aria-busy=false]')");
    }

    await addProvider('input', 'recognizer');
    await press('#settings-speech');
    await check('local diagnostic cleared on leaving settings page', "!q('#speech-microphone-play')");
    await addProvider('output', 'speaker');
    await check('saved key is hidden', "q('#speech-provider-key').value === '' && (await window.harness.speech.catalog()).providers.output[0].hasKey");
    assert.ok(!(await run<string>('window.harness.speech.catalog().then(JSON.stringify)')).includes('speech-test-credential'));
    await run("input('#speech-provider-url', " + JSON.stringify(url + '/alternate') + ")");
    await press('#save-speech-provider');
    await check('changed address drops previous key', "q('#save-speech-provider:disabled[aria-busy=false]') && !(await window.harness.speech.catalog()).providers.output[0].hasKey");
    await run("input('#speech-provider-url', " + JSON.stringify(url) + ")");
    await press('#save-speech-provider');
    await check('restored test endpoint', "q('#save-speech-provider:disabled[aria-busy=false]')");
    await press('#settings-speech');

    async function choose(selector: string, value?: string) {
      await run(`(() => {
        const field = q(${JSON.stringify(selector)});
        field.value = ${value === undefined ? 'field.options[1].value' : JSON.stringify(value)};
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    }

    await choose('#speech-input-model');
    await choose('#speech-output-model');
    await choose('#speech-input-language', 'zh');
    await run("input('#speech-max-recording', '20')");
    await press('#speech-input');
    await press('#speech-output');
    await press('#speech-save');
    await check('speech enabled', "q('.speech-form .speak-button') && q('#speech-save:disabled')");
    assert.equal(await run('window.harness.speech.catalog().then(value => value.routing.maxRecordingSeconds)'), 20);
    await press('#speech-microphone-check');
    await check('diagnostic sample recording', "q('#speech-microphone-check[data-phase=recording]')");
    await delay(450);
    await press('#speech-microphone-check');
    await check('recognition test ready', "q('#test-speech-input:enabled')");
    assert.equal(calls, 0);
    await press('#test-speech-input');
    await check('diagnostic transcription uses service', "q('.speech-test [role=status]')?.textContent === '语音测试'");
    assert.equal(calls, 1);
    assert.equal(language, 'zh');
    await run("input('#speech-sample', '试听自定义文本')");
    await press('.speech-form .speak-button');
    await check('real synthesis preview starts', "q('.speech-form .speak-button[aria-pressed=true]')");
    await check('real synthesis preview plays', "q('.speech-form .speak-button[aria-pressed=false]') && !q('.speech-test [role=alert]')");
    assert.equal(spoken?.input, '试听自定义文本');
    assert.equal(calls, 2);
    await capture('desktop-settings-speech.png');
    await press('#close-settings');
    await check('microphone available', "q('#dictate')");
    await run("input('#prompt', '草稿')");
    await press('#dictate');
    await check('microphone ready', "q('#dictate[data-phase=recording]')");
    await press('#cancel-dictation');
    await check('microphone released', "q('#dictate[data-phase=idle]')");
    assert.equal(await run("navigator.mediaDevices.getUserMedia({audio:true}).then(stream => (stream.getTracks().forEach(t => t.stop()), true), () => false)"), false);
    assert.equal(calls, 2);
    await press('#dictate');
    await check('second recording', "q('#dictate[data-phase=recording]')");
    await delay(700);
    await press('#dictate');
    await check('recognition appends without sending', "q('#prompt').value === '草稿\\n\\n语音测试'");
    assert.ok(audio);
    assert.equal(audio.readUInt32LE(24), 16000);
    assert.equal(audio.readUInt16LE(22), 1);
    await press('.speak-button');
    await check('reply playback starts', "chat('.speak-button[aria-pressed=true]')");
    await check('playback ended', "chat('.speak-button[aria-pressed=false]') && !chat('[role=alert]')");
    assert.ok(spoken);
    assert.equal(spoken.model, 'speaker');
    assert.equal(spoken.voice, 'voice-A');
    assert.ok(spoken.input.includes('已选择摘要') && !spoken.input.includes('先核对报告格式'));
    assert.equal(credential, '');
    assert.equal(calls, 4);
    await run("input('#prompt'," + JSON.stringify(initial) + ")");
    await press('#nav-settings');
    await press('#settings-speech');
    await press('#speech-input');
    await press('#speech-output');
    await press('#speech-save');
    await check('speech preferences saved', "q('#model-settings .app-toast [role=status]')?.textContent.includes('已保存') && q('#close-settings:enabled')");
    await press('#close-settings');
    await check('speech tools hidden', "!q('#model-settings') && !q('#dictate') && !q('.speak-button')");
    assert.deepEqual(await run('window.harness.speech.catalog().then(value => value.settings)'), {});
    assert.deepEqual(await run('window.harness.speech.catalog().then(value => Object.values(value.providers).map(items => items.length))'), [1, 1]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
