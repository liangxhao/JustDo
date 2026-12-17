import { useState, type FormEvent } from 'react';

import { defaultBrowserProfile, importedBrowserProfile, isBrowserProfileName } from '@shared/browser/browser.js';
import { useBrowser } from '@/features/browser/BrowserPanel';
import { useLanguage } from '@/services/i18n';
import { BrowserSettingsSelect } from '../browser-settings-controls';

const labels = {
  zh: {
    profile: '新标签页资料', description: '各资料的 Cookie 和网页存储独立保存。',
    embedded: '默认资料', imported: '导入的资料', create: '新建资料', name: '资料名称',
    help: '使用小写字母、数字和短横线，以字母或数字开头。', failed: '无法保存此资料。请检查名称是否已存在。',
    cancel: '取消', save: '新建',
  },
  en: {
    profile: 'Profile for new tabs', description: 'Cookies and site storage stay separate for each profile.',
    embedded: 'Default profile', imported: 'Imported profile', create: 'New profile', name: 'Profile name',
    help: 'Start with a lowercase letter or digit. Use lowercase letters, digits, and hyphens.', failed: 'Could not save the profile. Check for an existing name.',
    cancel: 'Cancel', save: 'Create',
  },
};

export function BrowserProfileSettings() {
  const t = labels[useLanguage()];
  const state = useBrowser();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function choose(value: string, create?: true) {
    setBusy(true);
    setFailed(false);
    try {
      if (!await window.harness.browser.chooseProfile(value, create)) setFailed(true);
      else if (create) { setCreating(false); setName(''); }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && isBrowserProfileName(name)) void choose(name, true);
  }

  return <>
    <div className="browser-settings-row">
      <div>
        <label htmlFor="browser-new-tab-profile">{t.profile}</label>
        <p id="browser-profile-description">{t.description}</p>
      </div>
      <div className="browser-profile-controls">
        <BrowserSettingsSelect id="browser-new-tab-profile" value={state?.newTabProfile ?? defaultBrowserProfile}
          aria-describedby="browser-profile-description" disabled={busy || !state}
          onChange={event => void choose(event.target.value)}>
          {(state?.profiles ?? [defaultBrowserProfile]).map(profile =>
            <option key={profile} value={profile}>{profile === defaultBrowserProfile ? t.embedded :
              profile === importedBrowserProfile ? t.imported : profile}</option>)}
        </BrowserSettingsSelect>
        <button type="button" id="browser-profile-create" disabled={busy || !state || creating}
          onClick={() => { setFailed(false); setCreating(true); }}>{t.create}</button>
      </div>
    </div>
    {creating && <form className="browser-settings-row browser-profile-new" onSubmit={submit}>
      <div>
        <label htmlFor="browser-profile-name">{t.name}</label>
        <p id="browser-profile-name-description">{t.help}</p>
      </div>
      <div className="browser-profile-controls">
        <input id="browser-profile-name" autoFocus autoComplete="off" autoCapitalize="off" maxLength={64}
          spellCheck={false} aria-describedby="browser-profile-name-description" value={name} disabled={busy}
          onChange={event => setName(event.target.value)} />
        <button type="button" disabled={busy} onClick={() => { setCreating(false); setFailed(false); }}>{t.cancel}</button>
        <button type="submit" id="browser-profile-save"
          disabled={busy || !isBrowserProfileName(name) || state?.profiles.includes(name)}>{t.save}</button>
      </div>
    </form>}
    {failed && <p className="browser-settings-feedback" role="alert">{t.failed}</p>}
  </>;
}
