// Capture locally until the user explicitly submits. A timeout only stops recording.
export async function record(signal: AbortSignal, ready: (end: () => void) => void, tick: (seconds: number) => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  let confirmed = false;
  const chunks: Blob[] = [];
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    const start = Date.now();
    const timer = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      tick(seconds);
      if (seconds >= 120) stop();
    }, 250);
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
      signal.removeEventListener('abort', stop);
    }
  } finally {
    for (const track of stream.getTracks()) track.stop();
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
