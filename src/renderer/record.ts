import { speechRecordingLimits } from '../speech.js';

interface RecordOptions {
  deviceId?: string;
  maxSeconds?: number;
  onLevel?: (level: number) => void;
}

// Capture locally until the user explicitly submits. A timeout only stops recording.
export async function record(
  signal: AbortSignal,
  ready: (end: () => void) => void,
  tick: (seconds: number) => void,
  { deviceId, maxSeconds = speechRecordingLimits.initial, onLevel }: RecordOptions = {},
) {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    video: false,
  });
  let confirmed = false;
  const chunks: Blob[] = [];
  let meter: AudioContext | undefined;
  let levelTimer: number | undefined;
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    if (onLevel) {
      meter = new AudioContext();
      const analyser = meter.createAnalyser();
      meter.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      levelTimer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
        onLevel(Math.min(1, rms * 5));
      }, 80);
      void meter.resume().catch(() => {});
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      tick(Math.min(maxSeconds, Math.floor((Date.now() - start) / 1000)));
    }, 250);
    const deadline = window.setTimeout(stop, maxSeconds * 1000);
    signal.addEventListener('abort', stop, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        recorder.ondataavailable = event => chunks.push(event.data);
        recorder.onerror = () => reject(new Error('Recording failed'));
        recorder.onstop = () => resolve();
        recorder.start();
        ready(() => { confirmed = true; stop(); });
      });
    } finally {
      clearInterval(timer);
      clearTimeout(deadline);
      signal.removeEventListener('abort', stop);
      stop();
    }
  } finally {
    clearInterval(levelTimer);
    for (const track of stream.getTracks()) track.stop();
    if (meter && meter.state !== 'closed') void meter.close().catch(() => {});
  }
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await new Blob(chunks).arrayBuffer());
  const audio = new OfflineAudioContext(1, buffer.length, 16000);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  source.start();
  const samples = (await audio.startRendering()).getChannelData(0);
  signal.throwIfAborted();
  return { confirmed, bytes: toWave(samples) };
}

function toWave(samples: Float32Array) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, bytes.byteLength - 44, true);
  samples.forEach((sample, i) => view.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, sample)) * 32767, true));
  return bytes;
}
