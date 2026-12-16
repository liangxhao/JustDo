import { KeyIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';

import type { BrowserBridge, BrowserHttpAuthRequest } from '@shared/browser/browser.js';
import { useLanguage } from '@/services/i18n';
import './browser-http-auth.css';

const labels = {
  zh: { title: '网站需要登录', description: '输入此网站的用户名和密码。', realm: '认证范围', username: '用户名',
    password: '密码', close: '关闭', cancel: '取消', submit: '登录' },
  en: { title: 'Website sign-in required', description: 'Enter your username and password for this website.', realm: 'Authentication realm',
    username: 'Username', password: 'Password', close: 'Close', cancel: 'Cancel', submit: 'Sign in' },
};

export function BrowserHttpAuthModal({ request, answer }: {
  request: BrowserHttpAuthRequest;
  answer: BrowserBridge['answerHttpAuth'];
}) {
  const t = labels[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  const cancel = () => { void answer({ id: request.id }).catch(() => false); };
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const username = fields.get('username');
    const password = fields.get('password');
    if (typeof username !== 'string' || typeof password !== 'string') return;
    setBusy(true);
    if (!await answer({ id: request.id, username, password }).catch(() => false)) setBusy(false);
  }

  return <dialog id="browser-http-auth" className="model-settings browser-http-auth" ref={dialog}
    aria-labelledby="browser-http-auth-title" aria-describedby="browser-http-auth-site"
    onCancel={event => { event.preventDefault(); cancel(); }}>
    <form onSubmit={event => void signIn(event)} aria-busy={busy}>
      <header>
        <span className="browser-http-auth-icon"><KeyIcon aria-hidden="true" /></span>
        <div>
          <h2 id="browser-http-auth-title">{t.title}</h2>
          <p id="browser-http-auth-site"><bdi>{request.origin}</bdi></p>
        </div>
        <button type="button" aria-label={t.close} onClick={cancel}><XMarkIcon /></button>
      </header>
      {request.realm ? <p>{t.realm} · <bdi>{request.realm}</bdi></p> : <p>{t.description}</p>}
      <label>{t.username}<input name="username" autoComplete="username" autoFocus maxLength={4096} /></label>
      <label>{t.password}<input name="password" type="password" autoComplete="current-password" maxLength={4096} /></label>
      <footer>
        <button id="browser-http-auth-cancel" type="button" onClick={cancel}>{t.cancel}</button>
        <button id="browser-http-auth-submit" type="submit" className="primary-action" disabled={busy}>{t.submit}</button>
      </footer>
    </form>
  </dialog>;
}
