import { ArrowTopRightOnSquareIcon, GlobeAltIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { BrowserLinkTarget } from '@shared/app/preferences.js';
import { PRODUCT_NAME } from '@shared/productMetadata.js';
import { ChromeExtensionInstall } from '@/chrome/settings/ChromeExtensionInstall';
import { ChromeConnectionSettings } from '@/chrome/settings/chrome-connections';
import { BrowserControlFeedback, type BrowserControl } from '@/features/browser-control/BrowserControl';
import { useLanguage } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import { EmbeddedBrowserSettings } from './browser/EmbeddedBrowserSettings';
import { BrowserSettingsSelect, BrowserSettingsSwitch } from './browser-settings-controls';
import './browser-settings.css';

const labels = {
  zh: {
    control: '允许助手控制内置浏览器', controlDescription: '开启后默认使用内置浏览器，关闭后使用 Chrome。也可以在对话中明确指定 Chrome。',
    linkTargets: '消息链接打开位置', web: '网页链接', html: '本地 HTML 文件',
    chrome: 'Google Chrome', system: '系统默认浏览器', systemHtml: '系统默认应用',
    webHelp: '点击消息中的网页地址时使用。', htmlHelp: '点击消息中的本地 HTML 文件时使用。',
    failure: '保存失败，请重试。',
  },
  en: {
    control: 'Allow the assistant to control the built-in browser',
    controlDescription: 'Use the built-in browser by default when enabled, or Chrome when disabled. You can also request Chrome in chat.',
    linkTargets: 'Open links from messages in', web: 'Web links', html: 'Local HTML files',
    chrome: 'Google Chrome', system: 'System default browser', systemHtml: 'System default app',
    webHelp: 'Where to open web links from messages.', htmlHelp: 'Where to open local HTML files from messages.',
    failure: 'Could not save your changes. Try again.',
  },
};

export function BrowserSettings({ control, disabled, onManage }: {
  control: BrowserControl; disabled: boolean;
  onManage(view: 'history' | 'downloads'): void;
}) {
  const t = labels[useLanguage()];
  const preferences = usePreferences();
  const [toggleBusy, lockToggle] = useState(false);
  const [linkBusy, lockLinks] = useState(false);
  const [error, report] = useState<'control' | 'links' | 'limit'>();
  const links = [
    { key: 'browserWebLinkTarget', label: t.web, hint: t.webHelp, system: t.system },
    { key: 'browserHtmlLinkTarget', label: t.html, hint: t.htmlHelp, system: t.systemHtml },
  ] as const;

  return <>
    <section className="browser-settings-card" id="browser-assistant-control">
      <header className="browser-settings-heading browser-settings-heading-control">
        <div>
          <h2 id="browser-embedded-control-title"><GlobeAltIcon aria-hidden="true" />{t.control}</h2>
          <p id="browser-embedded-control-description">{t.controlDescription}</p>
        </div>
        <BrowserSettingsSwitch id="browser-control-toggle" aria-labelledby="browser-embedded-control-title"
          aria-describedby="browser-embedded-control-description" aria-checked={!!control.view?.embeddedAllowed}
          aria-busy={toggleBusy || control.pending}
          disabled={disabled || toggleBusy || control.pending || !control.view} onClick={async () => {
            if (!control.view) return;
            lockToggle(true);
            report(undefined);
            try { if (!await control.setEmbeddedAllowed(!control.view.embeddedAllowed)) report('control'); }
            catch { report('control'); }
            finally { lockToggle(false); }
          }} />
      </header>
      {error === 'control' && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
      {(control.view?.switching || !control.view) && <BrowserControlFeedback control={control} />}
    </section>
    <ChromeExtensionInstall version={control.view?.bundledExtensionVersion} />
    <ChromeConnectionSettings control={control} />
    <section className="browser-settings-card" id="browser-link-settings">
      <header className="browser-settings-heading"><h2><ArrowTopRightOnSquareIcon aria-hidden="true" />{t.linkTargets}</h2></header>
      <div className="browser-settings-card-body">
        {links.map(item => <div className="browser-settings-row" key={item.key}>
          <label htmlFor={item.key} title={item.hint}>{item.label}</label>
          <BrowserSettingsSelect id={item.key} value={preferences[item.key]} disabled={linkBusy} onChange={async event => {
            const value = event.target.value;
            if (value !== BrowserLinkTarget.Embedded && value !== BrowserLinkTarget.Chrome && value !== BrowserLinkTarget.System) return;
            lockLinks(true);
            report(undefined);
            try { await savePreferences({ [item.key]: value }); }
            catch { report('links'); }
            finally { lockLinks(false); }
          }}>
            <option value={BrowserLinkTarget.Embedded}>{PRODUCT_NAME}</option>
            <option value={BrowserLinkTarget.Chrome}>{t.chrome}</option>
            <option value={BrowserLinkTarget.System}>{item.system}</option>
          </BrowserSettingsSelect>
        </div>)}
        {error === 'links' && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
      </div>
    </section>
    <EmbeddedBrowserSettings onManage={onManage} limitError={error === 'limit'}
      onLimitError={failed => report(failed ? 'limit' : undefined)} />
  </>;
}
