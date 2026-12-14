import { MicrophoneIcon, SpeakerWaveIcon, StopIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { speechTextLimit, type SpeechSettings as Services, type SpeechKind, type SpeechUpdate } from '../speech.js';
import { i18nService } from './i18n';
import { record } from './record';
import './speech.css';

const labels = {
  zh: {
    input: '语音识别', output: '回复朗读', save: '保存语音设置', saved: '已保存', reset: '撤销更改',
    note: '仅将确认转写的录音或点击朗读的回复发送到对应服务。关闭并保存会清除该连接。请使用受信任的地址。',
    url: '服务基址', model: '模型 ID', voice: '音色 ID', key: '密钥（可选）', keep: '留空保留已保存的密钥', clear: '清除密钥',
    invalid: '保存失败，请检查服务地址、模型、音色和系统凭据存储。', sample: '试听', test: '你好，这是语音试听。',
    start: '开始录音', cancel: '取消', submit: '结束并转写', wait: '转写中', pending: '正在连接麦克风',
    speak: '朗读', stop: '停止朗读', failed: '朗读失败，请检查语音设置', limit: '朗读最多支持 4096 个字符',
    error: '录音或转写失败，请检查麦克风和语音服务。', confirm: '转写录音', recording: '录音中',
  },
  en: {
    input: 'Speech recognition', output: 'Read aloud', save: 'Save speech settings', saved: 'Saved', reset: 'Undo changes',
    note: 'Only recordings submitted for transcription and replies you choose to play go to the corresponding service. Use trusted endpoints. Saving a disabled service clears its connection.',
    url: 'Service base URL', model: 'Model ID', voice: 'Voice ID', key: 'Optional key', keep: 'Leave blank to keep saved key', clear: 'Clear key',
    invalid: 'Check the endpoint, model, voice and secure storage.', sample: 'Preview', test: 'Hello, this is a voice preview.',
    start: 'Start recording', cancel: 'Cancel', submit: 'Finish and transcribe', wait: 'Transcribing', pending: 'Connecting microphone',
    speak: 'Read aloud', stop: 'Stop reading', failed: 'Playback failed. Check speech settings.', limit: 'Maximum 4096 characters',
    error: 'Unable to record or transcribe. Check microphone and service.', confirm: 'Transcribe recording', recording: 'Recording',
  },
};

const api = window.harness.speech;
let services: Services = {};
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: Services) {
  services = next;
  listeners.forEach(notify => notify());
}
const useServices = () => useSyncExternalStore(subscribe, () => services);
void api.settings().then(publish);

type Draft = { enabled: boolean; baseURL: string; model: string; voice: string; apiKey: string; clear: boolean };

function form(value: Services) {
  const draft = (kind: SpeechKind): Draft => ({
    enabled: !!value[kind], baseURL: value[kind]?.baseURL ?? '', model: value[kind]?.model ?? '',
    voice: value[kind]?.voice ?? '', apiKey: '', clear: false,
  });
  return { input: draft('input'), output: draft('output') };
}

export function SpeechSettings({ editing, lock }: { editing(value: boolean): void; lock(value: boolean): void }) {
  const saved = useServices();
  const [draft, setDraft] = useState<ReturnType<typeof form>>();
  const [status, update] = useState<'saving' | 'saved' | 'invalid'>();
  const t = labels[i18nService.getLanguage()];
  const values = draft ?? form(saved);
  const reset = () => { setDraft(undefined); editing(false); update(undefined); };
  const save = async () => {
    if (!draft) return;
    update('saving');
    lock(true);
    const changes: SpeechUpdate = {};
    for (const kind of ['input', 'output'] as const) {
      const d = draft[kind];
      changes[kind] = d.enabled ? { model: d.model, voice: d.voice, baseURL: d.baseURL,
        apiKey: d.clear ? '' : d.apiKey || undefined } : null;
    }
    try {
      publish(await api.settings(changes));
      reset();
      update('saved');
    } catch { update('invalid'); }
    finally { lock(false); }
  };
  return <form className="profile-form speech-form" onSubmit={event => { event.preventDefault(); void save(); }}>
    <p>{t.note}</p>
    {(['input', 'output'] as const).map(kind => {
      const d = values[kind];
      const keep = saved[kind]?.hasKey && d.baseURL === saved[kind]?.baseURL;
      const change = (patch: Partial<Draft>) => {
        setDraft({ ...values, [kind]: { ...d, ...patch } });
        editing(true);
        update(undefined);
      };
      return <fieldset key={kind} className="settings-card" disabled={status === 'saving'}>
        <label className="setting-row"><input type="checkbox" id={'speech-' + kind} checked={d.enabled}
          onChange={event => change({ enabled: event.target.checked })} /><strong>{t[kind]}</strong>
          <small>{kind === 'input' ? 'POST /audio/transcriptions' : 'POST /audio/speech'}</small></label>
        {d.enabled && <div className="speech-fields">
          <label>{t.url}<input type="url" id={kind + '-base'} required value={d.baseURL}
            onChange={event => change({ baseURL: event.target.value, apiKey: '', clear: false })} /></label>
          <label>{t.model}<input id={kind + '-model'} maxLength={256} required value={d.model}
            onChange={event => change({ model: event.target.value })} /></label>
          <label>{t.key}<input type="password" autoComplete="new-password" id={kind + '-key'} disabled={d.clear}
            value={d.apiKey} placeholder={keep ? t.keep : ''} onChange={event => change({ apiKey: event.target.value })} /></label>
          {kind === 'output' && <label>{t.voice}<input id="speech-voice" required maxLength={256} value={d.voice}
            onChange={event => change({ voice: event.target.value })} /></label>}
          {keep && <label><input type="checkbox" checked={d.clear}
            onChange={event => change({ clear: event.target.checked, apiKey: '' })} /> {t.clear}</label>}
        </div>}
      </fieldset>;
    })}
    {status === 'invalid' && <p role="alert">{t.invalid}</p>}
    <footer>
      {status === 'saved' && <p role="status">{t.saved}</p>}
      {!draft && <SpeakButton text={t.test} preview />}
      <button type="button" onClick={reset} disabled={!draft || status === 'saving'}>{t.reset}</button>
      <button type="submit" className="primary-action" id="speech-save" disabled={!draft || status === 'saving'}>{t.save}</button>
    </footer>
  </form>;
}

let stopPlayback: (() => void) | undefined;

export function SpeakButton({ text, preview }: { text: string; preview?: boolean }) {
  const { output } = useServices();
  const [state, set] = useState<'playing' | 'failed'>();
  const owner = useRef<() => void>(undefined);
  const t = labels[i18nService.getLanguage()];
  useEffect(() => () => owner.current?.(), [text, output]);
  if (!output) return null;
  const playing = state === 'playing';
  const long = text.length > speechTextLimit;
  const title = long ? t.limit : playing ? t.stop : preview ? t.sample : t.speak;
  const play = async () => {
    stopPlayback?.();
    if (playing) return;
    const context = new AudioContext();
    const stop = () => {
      if (stopPlayback !== stop) return;
      stopPlayback = owner.current = undefined;
      void api.stop('output');
      void context.close();
      set(undefined);
    };
    owner.current = stopPlayback = stop;
    set('playing');
    try {
      await context.resume();
      if (owner.current !== stop) return;
      const data = await api.synthesize(text);
      if (!data || owner.current !== stop) return stop();
      const audio = await context.decodeAudioData(new Uint8Array(data).buffer);
      if (owner.current !== stop) return;
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.onended = stop;
      source.start();
    } catch {
      if (owner.current === stop) { stop(); set('failed'); }
    }
  };
  return <>
    <button type="button" className="speak-button" onClick={() => void play()} title={title} aria-label={title}
      aria-pressed={playing} disabled={long || !text.trim()}>
      {playing ? <StopIcon /> : <SpeakerWaveIcon />}{preview && title}
    </button>
    {state === 'failed' && <small role="alert">{t.failed}</small>}
  </>;
}

type Phase = 'pending' | 'recording' | 'confirm' | 'wait' | 'error';

export function Dictation({ append, id = 'dictate' }: { append(text: string): void; id?: string }) {
  const { input } = useServices();
  const [phase, setPhase] = useState<Phase>();
  const [seconds, count] = useState(0);
  const current = useRef<AbortController>(undefined);
  const finish = useRef<() => void>(undefined);
  const t = labels[i18nService.getLanguage()];
  function cancel() {
    current.current?.abort();
    current.current = undefined;
    finish.current = undefined;
    setPhase(undefined);
  }
  useEffect(() => cancel, []);
  if (!input) return null;
  async function start() {
    stopPlayback?.();
    const job = new AbortController();
    current.current = job;
    job.signal.addEventListener('abort', () => { void api.stop('input'); });
    setPhase('pending');
    count(0);
    try {
      await api.microphone();
      job.signal.throwIfAborted();
      const wav = await record(job.signal, done => {
        setPhase('recording');
        finish.current = done;
      }, count);
      job.signal.throwIfAborted();
      if (!wav.confirmed) {
        setPhase('confirm');
        await new Promise<void>((resolve, reject) => {
          finish.current = resolve;
          job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true });
        });
      }
      job.signal.throwIfAborted();
      setPhase('wait');
      const text = await api.transcribe(wav.bytes);
      if (job.signal.aborted) return;
      if (!text) throw new Error('No transcript');
      append(text);
      cancel();
    } catch {
      if (!job.signal.aborted) { cancel(); setPhase('error'); }
    }
  }
  const action = phase === 'recording' ? t.submit : phase === 'confirm' ? t.confirm : t.start;
  return <>
    {(!phase || phase === 'recording' || phase === 'confirm') &&
      <button id={id} type="button" title={action} aria-label={action} data-phase={phase ?? 'idle'}
        onClick={() => phase ? finish.current?.() : void start()}>
        {phase ? <>{phase === 'recording' && seconds + 's · '}{action}</> : <MicrophoneIcon />}
      </button>}
    {phase && <>
      {phase !== 'recording' && phase !== 'confirm' && <span role={phase === 'error' ? 'alert' : 'status'}>{t[phase]}</span>}
      <button id={id === 'dictate' ? 'cancel-dictation' : id + '-cancel'} type="button" data-phase={phase} title={t.cancel} aria-label={t.cancel} onClick={cancel}><XMarkIcon /></button>
    </>}
  </>;
}
