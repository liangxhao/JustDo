import { ArrowPathIcon, GlobeAltIcon } from '@heroicons/react/24/outline';

import type { BrowserState } from '@shared/browser/browser.js';
import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    title: '无法访问此网页', retry: '重新加载', crash: '网页停止响应，请重新加载。',
    notLoadedTitle: '网页尚未打开', notLoaded: '加载已结束。可以重新加载，或在地址栏输入其他网址。',
    address: '找不到网站地址，请检查网址和 DNS 设置。',
    timeout: '网页连接超时，请检查网络后重试。',
    certificate: '无法验证网站证书，请检查证书信任和系统时间。',
    connection: '无法连接到网站，请检查网络和浏览器代理设置。',
    load: '请检查网址和网络后重试。',
  },
  en: {
    title: 'Unable to reach this page', retry: 'Reload', crash: 'The page stopped responding. Reload to try again.',
    notLoadedTitle: 'Page not opened', notLoaded: 'Loading ended. Reload or enter another address.',
    address: 'The site address could not be found. Check the address and DNS settings.',
    timeout: 'The connection timed out. Check the network and try again.',
    certificate: 'The website certificate could not be verified. Check certificate trust and the system clock.',
    connection: 'Could not connect to the site. Check the network and browser proxy settings.',
    load: 'Check the address and your connection, then try again.',
  },
};

function messageKey(type: NonNullable<BrowserState['error']>, code?: string) {
  if (type === 'not-loaded') return 'notLoaded';
  if (type === 'crash') return 'crash';
  if (code === 'ERR_NAME_NOT_RESOLVED') return 'address';
  if (code === 'ERR_TIMED_OUT' || code === 'ERR_CONNECTION_TIMED_OUT') return 'timeout';
  if (code?.startsWith('ERR_CERT_')) return 'certificate';
  if (code && /^ERR_(?:CONNECTION_|INTERNET_|PROXY_|TUNNEL_)/.test(code)) return 'connection';
  return 'load';
}

export function BrowserLoadErrorPage({ type, code, retry, disabled }: {
  type: NonNullable<BrowserState['error']>; code?: string; retry(): void; disabled: boolean;
}) {
  const t = labels[i18nService.getLanguage()];
  return <div className="browser-load-error" role="alert">
    <div className="browser-load-error-content">
      <span className="browser-load-error-icon"><GlobeAltIcon aria-hidden="true" /></span>
      <h2>{type === 'not-loaded' ? t.notLoadedTitle : t.title}</h2>
      <p>{t[messageKey(type, code)]}</p>
      {code && <code>{code}</code>}
      <button id="browser-retry" type="button" onClick={retry} disabled={disabled}>
        <ArrowPathIcon aria-hidden="true" />{t.retry}
      </button>
    </div>
  </div>;
}
