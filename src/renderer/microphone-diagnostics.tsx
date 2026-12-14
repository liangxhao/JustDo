import { MicrophoneIcon, SpeakerWaveIcon, StopIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import { i18nService } from './i18n';
import { record } from './record';
import './microphone-diagnostics.css';

const sampleSeconds = 10;
const labels = {
  zh: {
    title: '麦克风检测', description: '录制最多 10 秒，查看输入音量并在本机回放。',
    start: '开始检测', stop: '停止录音', requesting: '正在连接麦克风', finishing: '正在处理录音',
    level: '输入音量', play: '回放录音', stopPlayback: '停止回放',
    quiet: '检测到的声音很小，请检查麦克风的输入音量。',
    permission: '麦克风访问失败，请检查系统麦克风权限。',
    failed: '录音失败，请检查所选麦克风是否可用。', playbackFailed: '录音回放失败。',
    elapsed: (seconds: number) => `${seconds} / ${sampleSeconds} 秒`,
  },
  en: {
    title: 'Microphone check', description: 'Record up to 10 seconds to check the input level and play it back locally.',
    start: 'Start check', stop: 'Stop recording', requesting: 'Connecting microphone', finishing: 'Processing recording',
    level: 'Input level', play: 'Play recording', stopPlayback: 'Stop playback',
    quiet: 'The recording is very quiet. Check your microphone input volume.',
    permission: 'Microphone access failed. Check the system microphone permission.',
    failed: 'Recording failed. Check that the selected microphone is available.', playbackFailed: 'Unable to play the recording.',
    elapsed: (seconds: number) => `${seconds} / ${sampleSeconds} s`,
  },
};

type CapturePhase = 'idle' | 'requesting' | 'recording' | 'finishing';
type DiagnosticError = 'permission' | 'failed' | 'playbackFailed';

export function MicrophoneDiagnostics({ deviceId, onDevicesChanged, onSample }: {
  deviceId: string;
  onDevicesChanged?: () => void;
  onSample?: (wav?: ArrayBuffer) => void;
}) {
  const t = labels[i18nService.getLanguage()];
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [sample, setSample] = useState<ArrayBuffer>();
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<DiagnosticError>();
  const capture = useRef<AbortController>();
  const finish = useRef<() => void>();
  const playback = useRef<AudioContext>();
  const sampleChanged = useRef(onSample);
  sampleChanged.current = onSample;

  function release() {
    capture.current?.abort();
    capture.current = undefined;
    finish.current = undefined;
    const audio = playback.current;
    playback.current = undefined;
    if (audio) void audio.close().catch(() => {});
  }

  useEffect(() => {
    function reset() {
      release();
      setPhase('idle');
      setLevel(0);
      setPeak(0);
      setElapsed(0);
      setSample(undefined);
      sampleChanged.current?.();
      setPlaying(false);
      setError(undefined);
    }
    reset();
    function onVisibilityChange() {
      if (document.hidden) reset();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      release();
      sampleChanged.current?.();
    };
  }, [deviceId]);

  async function start() {
    if (document.hidden || capture.current) return;
    release();
    const job = new AbortController();
    capture.current = job;
    setPhase('requesting');
    setSample(undefined);
    sampleChanged.current?.();
    setLevel(0);
    setPeak(0);
    setElapsed(0);
    setPlaying(false);
    setError(undefined);
    try {
      await window.harness.speech.microphone('diagnostic');
      if (job.signal.aborted) {
        void window.harness.speech.stop('input');
        return;
      }
      const result = await record(job.signal, end => {
        finish.current = end;
        setPhase('recording');
        onDevicesChanged?.();
      }, setElapsed, {
        deviceId,
        maxSeconds: sampleSeconds,
        onLevel: value => {
          const percent = Math.round(value * 100);
          setLevel(percent);
          setPeak(previous => Math.max(previous, percent));
        },
      });
      if (!job.signal.aborted) {
        setSample(result.bytes);
        sampleChanged.current?.(result.bytes);
      }
    } catch (failure) {
      if (!job.signal.aborted) setError(failure instanceof DOMException && failure.name === 'NotAllowedError' ? 'permission' : 'failed');
    } finally {
      if (capture.current === job) {
        capture.current = undefined;
        finish.current = undefined;
        setPhase('idle');
        setLevel(0);
      }
    }
  }

  function toggleRecording() {
    if (phase === 'recording') {
      setPhase('finishing');
      finish.current?.();
    } else {
      void start();
    }
  }

  async function play() {
    if (!sample || document.hidden || capture.current) return;
    if (playback.current) {
      release();
      setPlaying(false);
      return;
    }
    setError(undefined);
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      playback.current = context;
      setPlaying(true);
      const buffer = await context.decodeAudioData(sample.slice(0));
      await context.resume();
      if (playback.current !== context) return;
      const audio = context.createBufferSource();
      audio.buffer = buffer;
      audio.connect(context.destination);
      audio.onended = () => {
        if (playback.current !== context) return;
        release();
        setPlaying(false);
      };
      audio.start();
    } catch {
      if (!context || playback.current === context) {
        release();
        setPlaying(false);
        setError('playbackFailed');
      }
    }
  }

  const quiet = sample && peak < 10;
  return <div className="microphone-diagnostics">
    <div className="microphone-diagnostics-header">
      <div><strong>{t.title}</strong><p>{t.description}</p></div>
      <button id="speech-microphone-check" type="button" className="primary-action" data-phase={phase}
        disabled={phase === 'requesting' || phase === 'finishing'} onClick={toggleRecording}>
        {phase === 'recording' ? <StopIcon /> : <MicrophoneIcon />}
        {phase === 'idle' ? t.start : phase === 'recording' ? t.stop : t[phase]}
      </button>
    </div>
    <div className="microphone-level" role="meter" aria-label={t.level} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={level}>
      <span style={{ width: `${level}%` }} />
    </div>
    <div className="microphone-level-label"><span>{t.level}</span><span>{peak}%</span></div>
    {phase === 'recording' && <span className="microphone-elapsed">{t.elapsed(elapsed)}</span>}
    {sample && <div className="microphone-playback">
      <button id="speech-microphone-play" type="button" aria-pressed={playing} onClick={() => void play()}>
        {playing ? <StopIcon /> : <SpeakerWaveIcon />}{playing ? t.stopPlayback : t.play}
      </button>
      {quiet && <p role="status">{t.quiet}</p>}
    </div>}
    {error && <p role="alert">{t[error]}</p>}
  </div>;
}
