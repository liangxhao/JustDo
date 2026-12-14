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
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    calls++;
    if (req.url === '/v1/audio/transcriptions') {
      const offset = data.indexOf('RIFF');
      if (offset > 0 && data.includes('name="model"') && data.includes('recognizer')) {
        audio = data.subarray(offset, offset + data.readUInt32LE(offset + 4) + 8);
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
    await click('#nav-settings');
    await click('#settings-speech');
    for (const kind of ['input', 'output']) {
      await click('#speech-' + kind);
      await check(kind + ' fields', "q('#" + kind + "-base')");
      await run("input('#" + kind + "-base','" + url + "')");
      await run("input('#" + kind + "-model','" + (kind === 'input' ? 'recognizer' : 'speaker') + "')");
    }
    await run("input('#speech-voice', 'voice-A')");
    await run("input('#output-key', crypto.randomUUID())");
    await click('#speech-save');
    await check('speech enabled', "q('.speech-form .speak-button') && q('#speech-save:disabled')");
    await check('saved key is hidden', "q('#output-key').value === '' && (await window.harness.speech.settings()).output.hasKey");
    await click('.speech-fields input[type=checkbox]');
    await run("input('#output-base', '" + url + "/alternate')");
    await check('different endpoint accepts a new key', "q('#output-key:enabled') && q('#output-key').value === ''");
    await click('#speech-save');
    await check('changed address drops previous key', "q('#speech-save:disabled') && !(await window.harness.speech.settings()).output.hasKey");
    await run("input('#output-base', '" + url + "')");
    await click('#speech-save');
    await check('restored test endpoint', "q('.speech-form .speak-button') && q('#speech-save:disabled')");
    await capture('desktop-settings-speech.png');
    await click('#close-settings');
    await check('microphone available', "q('#dictate')");
    await run("input('#prompt', '草稿')");
    await click('#dictate');
    await check('microphone ready', "q('#dictate[data-phase=recording]')");
    await click('#cancel-dictation');
    await check('microphone released', "q('#dictate[data-phase=idle]')");
    assert.equal(await run("navigator.mediaDevices.getUserMedia({audio:true}).then(stream => (stream.getTracks().forEach(t => t.stop()), true), () => false)"), false);
    assert.equal(calls, 0);
    await click('#dictate');
    await check('second recording', "q('#dictate[data-phase=recording]')");
    await delay(700);
    await click('#dictate');
    await check('recognition appends without sending', "q('#prompt').value === '草稿\\n\\n语音测试'");
    assert.ok(audio);
    assert.equal(audio.readUInt32LE(24), 16000);
    assert.equal(audio.readUInt16LE(22), 1);
    await click('.speak-button');
    await check('playback ended', "chat('.speak-button[aria-pressed=false]') && !chat('[role=alert]')");
    assert.ok(spoken);
    assert.equal(spoken.model, 'speaker');
    assert.equal(spoken.voice, 'voice-A');
    assert.ok(spoken.input.includes('已选择摘要') && !spoken.input.includes('先核对报告格式'));
    assert.equal(credential, '');
    assert.equal(calls, 2);
    await run("input('#prompt'," + JSON.stringify(initial) + ")");
    await click('#nav-settings');
    await click('#settings-speech');
    await click('#speech-input');
    await click('#speech-output');
    await click('#speech-save');
    await check('speech preferences saved', "q('.speech-form [role=status]') && q('#close-settings:enabled')");
    await click('#close-settings');
    await check('speech tools hidden', "!q('#model-settings') && !q('#dictate') && !q('.speak-button')");
    assert.deepEqual(await run('window.harness.speech.settings()'), {});
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
