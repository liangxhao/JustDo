import { MicrophoneIcon, SpeakerWaveIcon, StopIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useCallback, useEffect, useRef, useState } from 'react';
import { speechTextLimit } from '@shared/speech/speech.js';
import { i18nService } from '@/services/i18n';
import { record } from '@/shared/audio/localAudioCapture';
import { useSpeechPlayback, useSpeechRecording } from './speech-store';
import './speech.css';

const labels = {
  zh: {
    sample: '试听',
    start: '开始录音', cancel: '取消', submit: '结束并转写', wait: '转写中', pending: '正在连接麦克风',
    speak: '朗读', stop: '停止朗读', failed: '朗读失败，请检查语音设置', limit: '朗读最多支持 4096 个字符',
    error: '录音或转写失败，请检查麦克风和语音服务。', confirm: '转写录音', recording: '录音中',
  },
  en: {
    sample: 'Preview',
    start: 'Start recording', cancel: 'Cancel', submit: 'Finish and transcribe', wait: 'Transcribing', pending: 'Connecting microphone',
    speak: 'Read aloud', stop: 'Stop reading', failed: 'Playback failed. Check speech settings.', limit: 'Maximum 4096 characters',
    error: 'Unable to record or transcribe. Check microphone and service.', confirm: 'Transcribe recording', recording: 'Recording',
  },
};

const api = window.harness.speech;

let stopPlayback: (() => void) | undefined;

export function SpeakButton({ text, preview }: { text: string; preview?: boolean }) {
  const output = useSpeechPlayback();
  const [state, set] = useState<'playing' | 'failed'>();
  const owner = useRef<() => void>(undefined);
  const t = labels[i18nService.getLanguage()];
  useEffect(() => {
    set(undefined);
    return () => owner.current?.();
  }, [text, output]);
  if (!output) return null;
  const playing = state === 'playing';
  const long = text.length > speechTextLimit;
  const title = long ? t.limit : playing ? t.stop : preview ? t.sample : t.speak;
  const play = async () => {
    stopPlayback?.();
    if (playing) return;
    let context: AudioContext;
    try { context = new AudioContext(); }
    catch { set('failed'); return; }
    let requesting = false;
    const stop = () => {
      if (stopPlayback !== stop) return;
      stopPlayback = owner.current = undefined;
      if (requesting) void api.stop('output');
      void context.close().catch(() => {});
      set(undefined);
    };
    owner.current = stopPlayback = stop;
    set('playing');
    try {
      await context.resume();
      if (owner.current !== stop) return;
      requesting = true;
      const data = await api.synthesize(text);
      requesting = false;
      if (!data || owner.current !== stop) return stop();
      const audio = await context.decodeAudioData(new Uint8Array(data).buffer);
      if (owner.current !== stop) return;
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.onended = stop;
      source.start();
    } catch {
      requesting = false;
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
  const input = useSpeechRecording();
  const [phase, setPhase] = useState<Phase>();
  const [seconds, count] = useState(0);
  const current = useRef<AbortController>(undefined);
  const finish = useRef<() => void>(undefined);
  const t = labels[i18nService.getLanguage()];
  const clear = useCallback(() => {
    current.current = undefined;
    finish.current = undefined;
    setPhase(undefined);
  }, []);
  const cancel = useCallback(() => {
    current.current?.abort();
    clear();
  }, [clear]);
  useEffect(() => cancel, [cancel, input]);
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
      }, count, input);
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
      clear();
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
