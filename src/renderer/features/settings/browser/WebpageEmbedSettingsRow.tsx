import { useState } from 'react';

import { useLanguage } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';

import { BrowserSettingsSwitch } from '../browser-settings-controls';

export function WebpageEmbedSettingsRow() {
  const zh = useLanguage() === 'zh';
  const { allowExternalEmbedUrls } = usePreferences();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  return <div className="browser-settings-row" data-setting="external-webpages">
    <div>
      <span id="browser-webpage-embed-label">{zh ? '允许消息内嵌外部网页' : 'Allow external webpages in messages'}</span>
      <p id="browser-webpage-embed-description">{zh
        ? '允许助手将网站嵌入消息，沿用下方的浏览器代理设置。切换立即保存，对之后加载的网页生效，已打开的网页不受影响。'
        : 'Let the assistant embed websites in messages using the browser proxy below. Changes save immediately for subsequent page loads. Open pages are unaffected.'}</p>
      {failed && <p role="alert">{zh ? '设置保存失败，请重试。' : 'Could not save the setting. Try again.'}</p>}
    </div>
    <BrowserSettingsSwitch id="allow-external-webpages" aria-labelledby="browser-webpage-embed-label"
      aria-describedby="browser-webpage-embed-description" aria-checked={allowExternalEmbedUrls} disabled={saving}
      onClick={async () => {
        setSaving(true);
        setFailed(false);
        try { await savePreferences({ allowExternalEmbedUrls: !allowExternalEmbedUrls }); }
        catch { setFailed(true); }
        finally { setSaving(false); }
      }} />
  </div>;
}
