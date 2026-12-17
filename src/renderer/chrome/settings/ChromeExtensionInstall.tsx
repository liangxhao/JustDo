import { ArrowTopRightOnSquareIcon, ChevronDownIcon, FolderOpenIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { chromeSetupAddresses } from '@shared/chrome/chrome.js';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import './chrome-settings.css';

const labels = {
  zh: {
    chromeInstall: '安装 Chrome 扩展', extensionPage: '打开扩展管理页', extensionFolder: '打开扩展文件夹',
    extensionVersion: '随包扩展版本', versionUnavailable: '暂不可用',
    versionHelp: '已安装版本可在 Chrome 扩展管理页的「详情」中查看。',
    extensionPurpose: '保持桌面应用运行，点击 Chrome 工具栏中的扩展图标即可在侧栏对话。如果只想聊天，无需配置下方的网页控制。',
    installSteps: '安装与更新步骤',
    installInstructions: '首次安装：\n（1）点击“打开扩展管理页”，将复制的地址粘贴到 Chrome 地址栏并打开，再开启“开发者模式”。\n（2）点击“打开扩展文件夹”，在 Chrome 扩展管理页选择“加载已解压的扩展程序”，并选中打开的扩展文件夹。\n（3）点击 Chrome 右上角的“扩展程序”找到此扩展。可点击图钉将它固定到工具栏。\n\n核对版本与更新：\n在扩展管理页找到此扩展，点击“详情”查看“版本”，与本页的扩展版本核对。升级后若无法连接，先重新加载扩展。仍无法连接时，移除旧扩展，再按上述步骤从当前扩展文件夹安装。',
    reloadExtension: '应用升级后若无法连接，请先重新加载扩展，仍无法连接时再重装。可在 Chrome 扩展管理页的“详情”中核对版本。',
    copied: '管理页地址已复制，请粘贴到 Chrome 地址栏并回车。',
    copiedChromeClosed: '管理页地址已复制。请手动打开 Chrome，再将地址粘贴到地址栏。',
    revealFailed: '无法打开随应用提供的扩展文件夹。', copyFailed: '无法复制 Chrome 扩展管理页地址。',
  },
  en: {
    chromeInstall: 'Install the Chrome extension', extensionPage: 'Open extensions page', extensionFolder: 'Open extension folder',
    extensionVersion: 'Bundled extension version', versionUnavailable: 'Unavailable',
    versionHelp: 'See the installed version under Details on the Chrome extensions page.',
    extensionPurpose: 'Keep the desktop app running and click the extension icon in the Chrome toolbar to chat in the side panel. Chat works without setting up page control.',
    installSteps: 'Installation and update instructions',
    installInstructions: 'First-time installation:\n(1) Select Open extensions page, paste the copied address into Chrome’s address bar and open it, then enable Developer mode.\n(2) Select Open extension folder, select “Load unpacked” on the Chrome extensions page, and select the folder that opened.\n(3) Select “Extensions” at the top right of Chrome to find this extension. Use the pin icon to keep it in the toolbar.\n\nChecking the version and updating:\nFind this extension on the extensions page and select Details → Version to compare it with the extension version shown here. If it cannot connect after an app upgrade, reload it first. If it still cannot connect, remove it, then follow the installation steps above using the current extension folder.',
    reloadExtension: 'If the extension cannot connect after an app update, reload it first. Reinstall it if the issue persists. Check the version under Details on Chrome’s extensions page.',
    copied: 'Extensions page address copied. Paste it into the Chrome address bar and press Enter.',
    copiedChromeClosed: 'Extensions page address copied. Open Chrome, then paste it into the address bar.',
    revealFailed: 'Could not open the bundled extension folder.', copyFailed: 'Could not copy the Chrome extensions page address.',
  },
};

export function ChromeExtensionInstall({ version }: { version?: string }) {
  const t = labels[useLanguage()];
  const showToast = useToast();
  const [copying, setCopying] = useState(false);
  const [revealing, setRevealing] = useState(false);

  async function copyPageAddress() {
    setCopying(true);
    try {
      const opened = await window.harness.chrome.openChromeSetup('extensions');
      showToast(`${opened ? t.copied : t.copiedChromeClosed} ${chromeSetupAddresses.extensions}`, 'success');
    } catch { showToast(t.copyFailed, 'error'); }
    finally { setCopying(false); }
  }

  async function revealFolder() {
    setRevealing(true);
    if (!await window.harness.chrome.revealExtension().catch(() => false)) showToast(t.revealFailed, 'error');
    setRevealing(false);
  }

  return <section className="browser-settings-card" id="browser-chrome-install" aria-labelledby="chrome-extension-install-title">
    <header className="browser-settings-heading browser-chrome-install-heading">
      <div className="browser-chrome-install-title">
        <h2 id="chrome-extension-install-title"><PuzzlePieceIcon aria-hidden="true" />{t.chromeInstall}</h2>
        <span id="chrome-extension-bundled-version" className="browser-chrome-install-version" title={t.versionHelp}>
          {t.extensionVersion} {version ?? t.versionUnavailable}
        </span>
      </div>
      <div className="browser-settings-actions">
        <button type="button" id="copy-chrome-extension-page" className="browser-settings-action"
          disabled={copying} onClick={() => void copyPageAddress()}>
          <ArrowTopRightOnSquareIcon aria-hidden="true" />{t.extensionPage}
        </button>
        <button type="button" id="open-chrome-extension-folder" className="browser-settings-action"
          disabled={revealing} onClick={() => void revealFolder()}>
          <FolderOpenIcon aria-hidden="true" />{t.extensionFolder}
        </button>
      </div>
    </header>
    <div className="browser-chrome-install-body">
      <p>{t.extensionPurpose}</p>
      <p>{t.reloadExtension}</p>
      <details id="chrome-extension-install-steps">
        <summary className="browser-chrome-install-summary">
          <ChevronDownIcon aria-hidden="true" />{t.installSteps}
        </summary>
        <p className="browser-chrome-install-steps">{t.installInstructions}</p>
      </details>
    </div>
  </section>;
}
