import { XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { type BrowserHistorySource, type BrowserImportBridge, BrowserImportKind, type BrowserImportResult, type BrowserSavedLogin } from '@shared/browser/browser-import.js';
import { defaultBrowserProfile, importedBrowserProfile } from '@shared/browser/browser.js';
import { useLanguage } from '@/services/i18n';
import './browser-import.css';

const labels = {
  zh: {
    title: '导入浏览器数据', close: '关闭', busy: '正在导入…',
    profile: '导入至', embedded: '默认资料', importedProfile: '导入的资料',
    passwords: '已保存的密码', passwordDescription: '选择 Chromium 浏览器导出的密码 CSV。密码会在本机加密保存。',
    sharedPasswords: '默认资料和导入的资料共用已保存的密码。',
    cookies: 'Cookie', cookieDescription: '选择 Cookie JSON 文件。只导入当前网站的 Cookie。',
    history: '浏览历史', historyDescription: '选择已安装浏览器的资料或 History 文件。导入地址会移除查询参数和片段。',
    source: '来源浏览器资料', importFromSource: '导入历史',
    sourceUnavailable: '暂时无法读取此资料。可关闭来源浏览器后重试，或选择 History 文件。',
    passwordManager: '打开 Chrome 密码管理器', passwordManagerUnavailable: '无法打开 Chrome 密码管理器。',
    chooseHistory: '选择 History 文件',
    invalid: '无法读取导出文件，请检查格式或重新导出。', unavailable: '无法导入，请确认网页仍然打开且系统安全存储可用。',
    imported: '已导入 {imported} 项，跳过 {skipped} 项。',
    fill: '填入已保存的密码', fillDescription: '选择此网站的账号，填入当前登录表单后可自行提交。',
    fillAccount: '填入', loading: '正在读取账号…', missing: '此网站没有已保存的账号。',
    fillFailed: '无法填入。请打开此网站的登录表单后重试。', noUsername: '无用户名',
    chooseCsv: '选择 CSV 文件', chooseJson: '选择 JSON 文件',
  },
  en: {
    title: 'Import browser data', close: 'Close', busy: 'Importing…',
    profile: 'Import into', embedded: 'Default profile', importedProfile: 'Imported profile',
    passwords: 'Saved passwords', passwordDescription: 'Select a password CSV exported by a Chromium browser. Passwords are encrypted on this device.',
    sharedPasswords: 'The default and imported profiles share saved passwords.',
    cookies: 'Cookies', cookieDescription: 'Select a cookie JSON file to import cookies for the current website.',
    history: 'Browsing history', historyDescription: 'Select an installed browser profile or a History file. Imported URLs omit queries and fragments.',
    source: 'Source browser profile', importFromSource: 'Import history',
    sourceUnavailable: 'This profile is temporarily unavailable. Close the source browser and try again, or select a History file.',
    passwordManager: 'Open Chrome Password Manager', passwordManagerUnavailable: 'Could not open Chrome Password Manager.',
    chooseHistory: 'Choose History file',
    invalid: 'Could not read the export. Check the file format or export it again.',
    unavailable: 'Could not import. Check that the page is still open and secure storage is available.',
    imported: '{imported} imported and {skipped} skipped.',
    fill: 'Fill saved password', fillDescription: 'Choose an account for this website. Review the filled login form before submitting it.',
    fillAccount: 'Fill', loading: 'Loading saved accounts…', missing: 'No saved accounts for this website.',
    fillFailed: 'Could not fill the form. Open the website’s login form and try again.', noUsername: 'No username',
    chooseCsv: 'Choose CSV file', chooseJson: 'Choose JSON file',
  },
};

interface Props { tabId: string; url: string; revision: number; bridge: BrowserImportBridge; close(): void }

export function BrowserImportDialog({ tabId, url, revision, bridge, close, profile = defaultBrowserProfile }: Props & { profile?: string }) {
  const t = labels[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BrowserImportResult>();
  const [sources, setSources] = useState<BrowserHistorySource[]>([]);
  const [selected, select] = useState('');
  const [fromProfile, setFromProfile] = useState(false);
  const [managerUnavailable, setManagerUnavailable] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    setSources([]);
    select('');
    void bridge.historySources(tabId, url, revision).then(entries => {
      if (!active) return;
      setSources(entries);
      select(entries[0]?.id ?? '');
    }).catch(() => {});
    return () => { active = false; };
  }, [bridge, tabId, url, revision]);
  async function choose(kind: BrowserImportKind, sourceId?: string) {
    setBusy(true);
    setFromProfile(sourceId !== undefined);
    setResult(undefined);
    try {
      const next = await bridge.importFile(tabId, url, kind, revision, sourceId);
      if (next.status !== 'canceled') setResult(next);
    } catch {
      setResult({ status: 'unavailable', imported: 0, skipped: 0 });
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} id="browser-import-dialog" className="model-settings browser-import-dialog" aria-label={t.title}
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={close} aria-busy={busy}>
    <header><h2>{t.title}</h2><button type="button" aria-label={t.close} disabled={busy} onClick={() => dialog.current?.close()}><XMarkIcon /></button></header>
    <p>{t.profile} · <bdi>{profile === defaultBrowserProfile ? t.embedded : profile === importedBrowserProfile ? t.importedProfile : profile}</bdi></p>
    <section><h3>{t.passwords}</h3><p>{t.passwordDescription}</p>
      {(profile === defaultBrowserProfile || profile === importedBrowserProfile) && <p>{t.sharedPasswords}</p>}
      <div className="browser-import-actions">
        <button type="button" id="browser-open-password-manager" disabled={busy} onClick={() => {
          setManagerUnavailable(false);
          void bridge.openPasswordManager(tabId, url, revision).then(ok => setManagerUnavailable(!ok), () => setManagerUnavailable(true));
        }}>{t.passwordManager}</button>
        <button type="button" id="browser-import-passwords" disabled={busy} onClick={() => void choose(BrowserImportKind.Passwords)}>{t.chooseCsv}</button>
      </div>
      {managerUnavailable && <p role="alert">{t.passwordManagerUnavailable}</p>}
    </section>
    <section><h3>{t.cookies}</h3><p>{t.cookieDescription}</p>
      <button type="button" id="browser-import-cookies" disabled={busy} onClick={() => void choose(BrowserImportKind.Cookies)}>{t.chooseJson}</button>
    </section>
    <section><h3>{t.history}</h3><p>{t.historyDescription}</p>
      {!!sources.length && <div className="browser-import-actions">
        <select id="browser-history-source" aria-label={t.source} value={selected} disabled={busy} onChange={event => select(event.target.value)}>
          {sources.map(source => <option key={source.id} value={source.id}>{source.browser} · {source.profile}</option>)}
        </select>
        <button type="button" id="browser-import-profile-history" disabled={busy || !selected}
          onClick={() => void choose(BrowserImportKind.History, selected)}>{t.importFromSource}</button>
      </div>}
      <button type="button" id="browser-import-history" disabled={busy}
        onClick={() => void choose(BrowserImportKind.History)}>{t.chooseHistory}</button>
    </section>
    {busy && <p role="status">{t.busy}</p>}
    {result?.status === 'complete' && <p role="status">{t.imported.replace('{imported}', String(result.imported)).replace('{skipped}', String(result.skipped))}</p>}
    {(result?.status === 'invalid' || result?.status === 'unavailable') && <p role="alert">{fromProfile ? t.sourceUnavailable : t[result.status]}</p>}
  </dialog>;
}

export function BrowserLoginFillDialog({ tabId, url, revision, bridge, close }: Props) {
  const t = labels[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [logins, setLogins] = useState<BrowserSavedLogin[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let current = true;
    void bridge.savedLogins(tabId, url, revision).then(
      rows => { if (current) setLogins(rows); },
      () => { if (current) { setLogins([]); setFailed(true); } },
    );
    return () => { current = false; };
  }, [bridge, tabId, url, revision]);
  async function fill(id: string) {
    setBusy(true);
    setFailed(false);
    try {
      if (await bridge.fillLogin(tabId, url, id, revision)) dialog.current?.close();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} id="browser-fill-login-dialog" className="model-settings browser-import-dialog" aria-label={t.fill}
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={close} aria-busy={busy}>
    <header><h2>{t.fill}</h2><button type="button" aria-label={t.close} disabled={busy} onClick={() => dialog.current?.close()}><XMarkIcon /></button></header>
    <p>{t.fillDescription}</p>
    {!failed && !logins?.length && <p role="status">{logins ? t.missing : t.loading}</p>}
    {!!logins?.length && <ul>{logins.map(login => <li key={login.id}>
      <bdi>{login.username || t.noUsername}</bdi><button type="button" disabled={busy} onClick={() => void fill(login.id)}>{t.fillAccount}</button>
    </li>)}</ul>}
    {failed && <p role="alert">{t.fillFailed}</p>}
  </dialog>;
}
