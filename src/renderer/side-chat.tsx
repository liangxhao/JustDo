import { useEffect, useState } from 'react';

import { Status } from '../protocol.js';
import { Conversation } from './conversation';
import { i18nService } from './i18n';

const labels = {
  zh: { intro: '临时聊天，关闭标签或切换主会话后消失。', placeholder: '随心输入', send: '发送', stop: '停止',
    failed: '侧边聊天已中断，请检查连接后重新打开。', uncertain: '未能确认发送结果，请核对对话。' },
  en: { intro: 'Temporary chat. Closing this tab or switching chats clears it.', placeholder: 'Ask anything',
    send: 'Send', stop: 'Stop', failed: 'Interrupted. Check the connection and reopen this tab.',
    uncertain: 'Submission not confirmed. Check the conversation.' },
};

export function SideChat({ model }: { model: string }) {
  const [id] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<Snapshot>();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'' | 'failed' | 'uncertain'>('');
  const t = labels[i18nService.getLanguage()];
  const api = window.harness;
  useEffect(() => {
    const unsubscribe = api.watchSide((key, value) => { if (key === id) setState(value); });
    void api.side(id, 'open').then(ok => { if (!ok) setError('failed'); }).catch(() => setError('failed'));
    return () => { unsubscribe(); void api.side(id, 'close'); };
  }, [api, id]);
  const ready = !pending && state?.status === Status.Ready;
  const canSend = ready && !!text.trim();
  const running = state?.status === Status.Running || state?.status === Status.Stopping;
  async function send() {
    if (!canSend) return;
    setPending(true);
    setError('');
    try {
      if (await api.side(id, 'send', text.trim())) setText(current => current === text ? '' : current);
      else setError('uncertain');
    } catch { setError('uncertain'); }
    finally { setPending(false); }
  }
  return <div className="side-chat">
    <p>{t.intro}</p>
    <div className="messages">{state && <Conversation state={state} />}</div>
    {(error || state?.failure || state?.status === Status.Error || state?.status === Status.Unknown) &&
      <p role="alert">{error ? t[error] : t.failed}</p>}
    <div className="side-input">
      <textarea id="side-prompt" value={text} disabled={!ready} placeholder={t.placeholder}
        onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); void send();
          }
        }} />
      <footer><span>{model}</span>{running ?
        <button disabled={state.status !== Status.Running} onClick={() => {
          void api.side(id, 'stop', state.runId).catch(() => setError('failed'));
        }}>{t.stop}</button> : <button id="side-send" disabled={!canSend} onClick={() => void send()}>{t.send}</button>}</footer>
    </div>
  </div>;
}
