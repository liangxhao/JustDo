import { useEffect, useState } from 'react';

import type { DownloadLocation, DownloadLocationAction } from '@shared/browser/browser.js';
import { BrowserSettingsSwitch } from '../browser-settings-controls';
import { useLanguage } from '@/services/i18n';

const labels = {
  zh: {
    folder: '下载位置', choose: '更改', reset: '恢复系统位置', system: '系统下载文件夹',
    unavailable: '所选文件夹已不可用，下载时会使用系统下载文件夹。',
    failure: '无法读取或保存下载设置，请重试。',
    ask: '下载前询问保存位置', askHelp: '对在内置浏览器中发起的下载显示保存对话框。',
  },
  en: {
    folder: 'Download location', choose: 'Change', reset: 'Use system location', system: 'System downloads folder',
    unavailable: 'The selected folder is unavailable. Downloads use the system downloads folder.',
    failure: 'Could not read or save the download settings. Try again.',
    ask: 'Ask where to save each file before downloading', askHelp: 'Show the save dialog for downloads from the built-in browser.',
  },
};

export function BrowserDownloadLocationSettings() {
  const t = labels[useLanguage()];
  const [location, setLocation] = useState<DownloadLocation>();
  const [busy, lock] = useState(false);
  const [failed, report] = useState(false);
  useEffect(() => {
    let current = true;
    void window.harness.browser.downloadLocation()
      .then(value => { if (current) setLocation(value); }, () => { if (current) report(true); });
    return () => { current = false; };
  }, []);

  async function update(action: DownloadLocationAction) {
    if (busy) return;
    lock(true);
    report(false);
    try { setLocation(await window.harness.browser.downloadLocation(action)); }
    catch { report(true); }
    finally { lock(false); }
  }
  const directory = location?.custom ? location.directory : t.system;
  return <>
    <div className="browser-settings-row" id="browser-download-settings">
      <div>
        <span>{t.folder}</span>
        <p className="browser-download-directory" id="browser-download-location" title={directory}><bdi>{directory}</bdi></p>
        {location?.custom && !location.available && <p id="browser-download-location-unavailable" role="status">{t.unavailable}</p>}
      </div>
      <div className="browser-settings-actions">
        <button id="choose-download-location" type="button" disabled={busy} onClick={() => void update('choose')}>{t.choose}</button>
        {location?.custom && <button id="reset-download-location" type="button" disabled={busy}
          onClick={() => void update('reset')}>{t.reset}</button>}
      </div>
    </div>
    <div className="browser-settings-row">
      <span id="browser-ask-download-label" title={t.askHelp}>{t.ask}</span>
      <BrowserSettingsSwitch id="browser-ask-download" aria-labelledby="browser-ask-download-label"
        aria-checked={location?.askEveryTime ?? true} disabled={busy || !location}
        onClick={() => { if (location) void update({ askEveryTime: !location.askEveryTime }); }} />
    </div>
    {failed && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
  </>;
}
