import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { speechInputLanguages, speechRecordingLimits, speechTextLimit, type SpeechCatalog, type SpeechChoice,
  type SpeechKind, type SpeechRouting } from '@shared/speech/speech.js';
import { i18nService } from '@/services/i18n';
import { MicrophoneDiagnostics } from './microphone-diagnostics';
import { SpeakButton } from '@/features/speech/speech';
import { updateSpeechCatalog, useSpeechCatalog, useSpeechCatalogLoadStatus } from '@/features/speech/speech-store';

const labels = {
  zh: {
    input: '语音输入', transcription: '语音转文字', description: '将录音转为文字，填入当前输入框。',
    output: '回复朗读', readDescription: '使用语音合成播放助手的回复。',
    microphone: '麦克风设备', microphoneTip: '选择用于语音输入的麦克风。',
    defaultDevice: '系统默认', unnamedDevice: '麦克风', unavailableDevice: '已选麦克风不可用',
    manage: '管理模型', recognitionMode: '识别模式', synthesisMode: '朗读方式', online: '在线', protocol: '当前协议', compatible: 'OpenAI 兼容',
    recognitionModel: '识别模型', synthesisModel: '合成模型', chooseModel: '请选择模型', noModels: '请先在模型中添加服务商和模型',
    voice: '朗读音色', chooseVoice: '请选择音色', noVoices: '请先为该模型添加音色', source: '转写音源', microphoneOnly: '麦克风',
    language: '识别语言', languageTip: '在服务支持时，可指定录音语言。', auto: '自动识别',
    time: '最长录音时间', timeTip: '达到时限后停止录制，确认后才会转写。', seconds: '秒',
    recognitionTest: '识别这段录音', recognizing: '正在转写…', recognitionFailed: '转写失败，请检查语音识别模型和服务地址。',
    synthesisTest: '朗读效果测试', sample: '你好，这是语音试听。', saveToTest: '保存语音设置后即可测试。',
    loading: '正在读取语音设置…', loadFailed: '无法读取语音设置。', retry: '重试',
    saved: '已保存', saving: '正在保存…', save: '保存', cancel: '取消',
    failed: '无法保存语音设置，请检查模型、音色和最长录制时间。',
  },
  en: {
    input: 'Voice input', transcription: 'Speech to text', description: 'Turn a recording into text in the current input.',
    output: 'Read aloud', readDescription: 'Play assistant replies using speech synthesis.',
    microphone: 'Microphone device', microphoneTip: 'Choose a microphone for voice input.',
    defaultDevice: 'System default', unnamedDevice: 'Microphone', unavailableDevice: 'Selected microphone unavailable',
    manage: 'Manage models', recognitionMode: 'Recognition mode', synthesisMode: 'Synthesis mode', online: 'Online', protocol: 'Current protocol', compatible: 'OpenAI compatible',
    recognitionModel: 'Recognition model', synthesisModel: 'Synthesis model', chooseModel: 'Select a model', noModels: 'Add a provider and model in Models',
    voice: 'Voice', chooseVoice: 'Select a voice', noVoices: 'Add a voice to this model first', source: 'Audio source', microphoneOnly: 'Microphone',
    language: 'Recognition language', languageTip: 'Specify the recording language if supported by the service.', auto: 'Auto-detect',
    time: 'Maximum recording time', timeTip: 'Recording stops at this limit and waits for confirmation.', seconds: 'seconds',
    recognitionTest: 'Transcribe recording', recognizing: 'Transcribing…', recognitionFailed: 'Transcription failed. Check the recognition model and service URL.',
    synthesisTest: 'Playback preview', sample: 'Hello, this is a voice preview.', saveToTest: 'Save speech settings before testing.',
    loading: 'Loading speech settings…', loadFailed: 'Unable to read speech settings.', retry: 'Retry',
    saved: 'Saved', saving: 'Saving…', save: 'Save', cancel: 'Cancel',
    failed: 'Unable to save speech settings. Check the model, voice and recording time.',
  },
};

function VoiceRow({ id, title, description, children }: { id?: string; title: string; description?: string; children: ReactNode }) {
  return <div className="voice-setting-row">
    <div>{id ? <label htmlFor={id}>{title}</label> : <strong>{title}</strong>}
      {description && <p>{description}</p>}
    </div>
    <div className="voice-setting-control">{children}</div>
  </div>;
}

function modelRef(providerId?: string, modelId?: string) {
  return providerId && modelId ? JSON.stringify([providerId, modelId]) : '';
}

export function SpeechSettings({ editing, lock, onManage, footer }: {
  editing(value: boolean): void; lock(value: boolean): void; onManage(kind: SpeechKind, providerId?: string): void;
  footer: HTMLElement | null;
}) {
  const lang = i18nService.getLanguage();
  const t = labels[lang];
  const catalog = useSpeechCatalog();
  const load = useSpeechCatalogLoadStatus();
  if (!catalog) return load === 'failed'
    ? <div><p role="alert">{t.loadFailed}</p><button type="button" onClick={() => void updateSpeechCatalog().catch(() => {})}>{t.retry}</button></div>
    : <p role="status">{t.loading}</p>;
  return <VoiceForm catalog={catalog} editing={editing} lock={lock} onManage={onManage} footer={footer} />;
}

function VoiceForm({ catalog, editing, lock, onManage, footer }: {
  catalog: SpeechCatalog; editing(value: boolean): void; lock(value: boolean): void;
  onManage(kind: SpeechKind, providerId?: string): void; footer: HTMLElement | null;
}) {
  const lang = i18nService.getLanguage();
  const t = labels[lang];
  const languages = new Intl.DisplayNames([lang], { type: 'language' });
  const [draft, setDraft] = useState<SpeechRouting>();
  const [seconds, setSeconds] = useState<string>();
  const [status, setStatus] = useState<'saving' | 'failed' | 'saved'>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceRefresh, setDeviceRefresh] = useState(0);
  const refreshDevices = useCallback(() => setDeviceRefresh(value => value + 1), []);
  const [sample, setSample] = useState<ArrayBuffer>();
  const [test, setTest] = useState<{ phase: 'waiting' | 'failed' } | { phase: 'ready'; text: string }>();
  const recognition = useRef<AbortController>(undefined);
  const values = draft ?? catalog.routing;
  const pending = !!draft || seconds !== undefined;
  const saving = status === 'saving';
  const [preview, setPreview] = useState(t.sample);

  useEffect(() => {
    const media = navigator.mediaDevices;
    let mounted = true;
    const refresh = () => {
      void media.enumerateDevices().then(result => {
        if (mounted) setDevices(result.filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default'));
      }, () => {});
    };
    refresh();
    media.addEventListener('devicechange', refresh);
    return () => {
      mounted = false;
      media.removeEventListener('devicechange', refresh);
    };
  }, [deviceRefresh]);
  useEffect(() => () => cancelRecognition(), []);

  function change(patch: Partial<SpeechRouting>) {
    cancelRecognition();
    setTest(undefined);
    setDraft({ ...values, ...patch });
    setStatus(undefined);
    editing(true);
  }

  function reset() {
    setDraft(undefined);
    setSeconds(undefined);
    setStatus(undefined);
    editing(false);
  }

  function cancelRecognition() {
    if (recognition.current) {
      recognition.current.abort();
      recognition.current = undefined;
      void window.harness.speech.stop('input');
    }
  }

  function newSample(next?: ArrayBuffer) {
    cancelRecognition();
    setSample(next);
    setTest(undefined);
  }

  async function transcribeSample(recording: ArrayBuffer) {
    const job = new AbortController();
    recognition.current = job;
    setTest({ phase: 'waiting' });
    try {
      const text = await window.harness.speech.transcribe(recording);
      if (!job.signal.aborted) setTest(text ? { phase: 'ready', text } : { phase: 'failed' });
    } catch {
      if (!job.signal.aborted) setTest({ phase: 'failed' });
    } finally {
      if (recognition.current === job) recognition.current = undefined;
    }
  }

  async function save() {
    if (!pending || saving) return;
    setStatus('saving');
    lock(true);
    try {
      await updateSpeechCatalog({ type: 'route',
        routing: { ...values, maxRecordingSeconds: seconds === undefined ? values.maxRecordingSeconds : Number(seconds) } });
      reset();
      setStatus('saved');
    } catch {
      setStatus('failed');
    } finally {
      lock(false);
    }
  }

  function controls(kind: SpeechKind) {
    const input = kind === 'input';
    const choice = values[kind];
    const provider = catalog.providers[kind].find(row => row.id === choice.providerId);
    const model = provider?.models.find(row => row.id === choice.modelId);
    const options = catalog.providers[kind].flatMap(row => row.models.map(item => ({
      providerId: row.id, modelId: item.id, voice: item.voices[0]?.id,
      value: modelRef(row.id, item.id), label: item.name + ' · ' + row.name,
    })));
    const title = input ? t.transcription : t.output;
    const usable = !!model && (input || !!model.voices.find(voice => voice.id === choice.voice));
    const changeChoice = (next: SpeechChoice) => change({ [kind]: next });

    return <>
      <div className="voice-route-heading">
        <div>
          <div className="voice-route-title"><strong>{title}</strong>
            <button type="button" className="voice-model-link" id={'manage-speech-' + kind}
              onClick={() => onManage(kind, choice.providerId)}>{t.manage}</button>
          </div>
          <p>{input ? t.description : t.readDescription}</p>
        </div>
        <button type="button" id={'speech-' + kind} className="voice-switch" role="switch" aria-label={title}
          aria-checked={choice.enabled} disabled={!choice.enabled && !usable} onClick={() => changeChoice({ ...choice, enabled: !choice.enabled })}>
          <span />
        </button>
      </div>
      <VoiceRow title={input ? t.recognitionMode : t.synthesisMode}><span>{t.online}</span></VoiceRow>
      <VoiceRow id={'speech-' + kind + '-model'} title={input ? t.recognitionModel : t.synthesisModel}>
        <select id={'speech-' + kind + '-model'} value={model ? modelRef(choice.providerId, choice.modelId) : ''}
          disabled={!options.length} onChange={event => {
            const selected = options.find(option => option.value === event.target.value);
            changeChoice(selected ? { providerId: selected.providerId, modelId: selected.modelId, voice: selected.voice,
              enabled: choice.enabled && (input || !!selected.voice) } : { enabled: false });
          }}>
          <option value="">{options.length ? t.chooseModel : t.noModels}</option>
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </VoiceRow>
      {model && <VoiceRow title={t.protocol}><span>{t.compatible}</span></VoiceRow>}
      {input ? <>
        <VoiceRow title={t.source}><span>{t.microphoneOnly}</span></VoiceRow>
        <VoiceRow id="speech-input-language" title={t.language} description={t.languageTip}>
          <select id="speech-input-language" value={values.inputLanguage} onChange={event => change({ inputLanguage: event.target.value })}>
            {speechInputLanguages.map(language => <option key={language} value={language}>{language ? languages.of(language) : t.auto}</option>)}
          </select>
        </VoiceRow>
        <VoiceRow id="speech-max-recording" title={t.time} description={t.timeTip}>
          <div className="voice-duration">
            <input id="speech-max-recording" type="number" value={seconds ?? values.maxRecordingSeconds} required
              min={speechRecordingLimits.min} max={speechRecordingLimits.max} onChange={event => {
                cancelRecognition();
                setTest(undefined);
                setSeconds(event.target.value);
                setStatus(undefined);
                editing(true);
              }} />
            <small>{t.seconds}</small>
          </div>
        </VoiceRow>
      </> : <VoiceRow id="speech-voice" title={t.voice}>
        <select id="speech-voice" value={choice.voice ?? ''} disabled={!model?.voices.length}
          onChange={event => changeChoice({ ...choice, voice: event.target.value || undefined, enabled: choice.enabled && !!event.target.value })}>
          <option value="">{model && !model.voices.length ? t.noVoices : t.chooseVoice}</option>
          {model?.voices.map(voice => <option key={voice.id} value={voice.id}>{voice.name}</option>)}
        </select>
      </VoiceRow>}
    </>;
  }

  const actions = <footer className="language-model-footer voice-footer">
    {status === 'failed' && <p role="alert">{t.failed}</p>}
    {status === 'saved' && <p role="status">{t.saved}</p>}
    <button type="button" onClick={reset} disabled={!pending || saving}>{t.cancel}</button>
    <button type="submit" form="speech-route-form" id="speech-save" disabled={!pending || saving}>
      {saving ? t.saving : t.save}
    </button>
  </footer>;

  return <>
    <form id="speech-route-form" className="voice-settings speech-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset className="settings-card voice-card" disabled={saving}>
        <h2>{t.input}</h2>
        <VoiceRow id="voice-input-device" title={t.microphone} description={t.microphoneTip}>
          <select id="voice-input-device" value={values.inputDeviceId} onChange={event => change({ inputDeviceId: event.target.value })}>
            <option value="">{t.defaultDevice}</option>
            {values.inputDeviceId && !devices.some(device => device.deviceId === values.inputDeviceId) &&
              <option value={values.inputDeviceId}>{t.unavailableDevice}</option>}
            {devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>
              {device.label || t.unnamedDevice + ' ' + (index + 1)}</option>)}
          </select>
        </VoiceRow>
        <MicrophoneDiagnostics deviceId={values.inputDeviceId}
          onDevicesChanged={refreshDevices} onSample={newSample} />
        <div className="voice-route">{controls('input')}
          {sample && catalog.settings.input && !pending && <div className="speech-test">
            <button type="button" id="test-speech-input" disabled={test?.phase === 'waiting'}
              onClick={() => void transcribeSample(sample)}>{test?.phase === 'waiting' ? t.recognizing : t.recognitionTest}</button>
            {test?.phase === 'ready' && <p role="status">{test.text}</p>}
            {test?.phase === 'failed' && <p role="alert">{t.recognitionFailed}</p>}
          </div>}
        </div>
      </fieldset>
      <fieldset className="settings-card voice-card" disabled={saving}>
        {controls('output')}
        {values.output.enabled && <div className="speech-test">
          <label htmlFor="speech-sample">{t.synthesisTest}</label>
          <textarea id="speech-sample" rows={2} value={preview} maxLength={speechTextLimit}
            onChange={event => setPreview(event.target.value)} />
          {pending ? <p>{t.saveToTest}</p> : <SpeakButton text={preview} preview />}
        </div>}
      </fieldset>
    </form>
    {footer ? createPortal(actions, footer) : actions}
  </>;
}
