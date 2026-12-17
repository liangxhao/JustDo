import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';

import logo from '../../../../../resources/icons/logo.png';
import type { AppUpdateState } from '@shared/app/appUpdate.js';
import { PRODUCT_NAME } from '@shared/productMetadata.js';
import { useToast } from '@/app/shell/toast-context';
import { useLanguage } from '@/services/i18n';
import { useApplicationInfo } from '../use-application-info';
import { AppUpdateSection } from './app-update-section';
import './about-settings.css';

const labels = {
  zh: {
    about: '关于', description: '本地优先的智能桌面助手', copy: '复制版本信息',
    copied: '已复制版本信息。', copyFailed: '无法复制版本信息。', unavailable: '暂时无法读取版本信息。',
  },
  en: {
    about: 'About', description: 'A local-first intelligent desktop assistant', copy: 'Copy version info',
    copied: 'Version info copied.', copyFailed: 'Could not copy version info.', unavailable: 'Version info is unavailable.',
  },
};

export function AboutSettings({ update }: { update: AppUpdateState | null | undefined }) {
  const t = labels[useLanguage()];
  const info = useApplicationInfo();
  const showToast = useToast();

  async function copyVersion() {
    if (!info) return;
    try {
      await navigator.clipboard.writeText([PRODUCT_NAME + ' ' + info.version, info.platform, 'Electron ' + info.electron].join('\n'));
      showToast(t.copied, 'success');
    } catch { showToast(t.copyFailed, 'error'); }
  }

  return <div className="about-settings">
    <section className="about-section" aria-labelledby="app-about-title">
      <h2 id="app-about-title">{t.about}</h2>
      <div className="about-card about-brand">
        <div className="about-brand-logo"><img src={logo} alt="" /></div>
        <div className="about-brand-info">
          <div className="about-brand-name">
            <strong>{PRODUCT_NAME}</strong>
            {info && <bdi id="app-version">{info.version}</bdi>}
          </div>
          <p>{t.description}</p>
          {info && <p className="about-platform">{info.platform} · Electron {info.electron}</p>}
          {info === null && <p role="alert">{t.unavailable}</p>}
        </div>
        <button id="copy-build" type="button" disabled={!info} onClick={() => void copyVersion()}>
          <ClipboardDocumentIcon aria-hidden="true" />{t.copy}
        </button>
      </div>
    </section>
    <AppUpdateSection state={update} />
  </div>;
}
