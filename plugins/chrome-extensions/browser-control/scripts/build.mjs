import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const plugin = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(plugin, '../../..');
const files = ['manifest.json', 'popup.html', 'popup.css', 'options.html'];

const translations = {
  en: {
    extensionName: 'Browser Control', extensionDescription: 'Connect approved Chrome tabs to the desktop browser control tool.',
    pairing: 'Pairing information from desktop browser settings', connect: 'Pair manually', share: 'Share this tab',
    unshare: 'Stop sharing', disconnect: 'Disconnect', pause: 'Pause this tab', resume: 'Resume sharing', settings: 'Settings',
    connected: 'Connected. Choose a page to share.', disconnected: 'Disconnected', paired: 'Connected to the desktop app',
    automaticConnection: 'Automatic connection', manualConnection: 'Manual connection', useLocal: 'Use local',
    tabAccess: 'Tab access', selected: 'Selected tabs', all: 'All eligible tabs',
    accessHint: 'In Selected tabs mode, use the toolbar popup to add tabs to the Browser Control group. Removing a tab from that group stops sharing.',
    waitingDesktop: 'Waiting for the desktop app. Leave it open, or use manual pairing below.',
    sharedPage: 'Shared page: $1', pairFailed: 'Could not connect. Generate a fresh pairing code and try again.',
    shareFailed: 'Open a supported web page and wait for it to finish loading.', actionFailed: 'This action could not be completed.',
  },
  zh_CN: {
    extensionName: '浏览器控制', extensionDescription: '让桌面应用的浏览器工具访问已授权的 Chrome 标签页。',
    pairing: '桌面应用浏览器设置中的配对信息', connect: '手动配对', share: '共享此标签页',
    unshare: '停止共享', disconnect: '断开连接', pause: '暂停此标签页', resume: '恢复共享', settings: '设置',
    connected: '已连接。请选择要共享的页面。', disconnected: '未连接', paired: '已连接桌面应用',
    automaticConnection: '自动连接', manualConnection: '手动连接', useLocal: '使用本机连接',
    tabAccess: '标签页访问权限', selected: '选定的标签页', all: '所有可共享标签页',
    accessHint: '在选定模式下，通过工具栏弹窗将标签页添加到 Browser Control 标签组。移出标签组后停止共享。',
    waitingDesktop: '正在等待桌面应用。请保持应用运行，也可在下方手动配对。',
    sharedPage: '已共享：$1', pairFailed: '无法连接。请生成新的配对码后重试。',
    shareFailed: '请打开受支持的网页并等待加载完成。', actionFailed: '未能完成此操作。',
  },
};

export async function assembleChromeExtension(outdir = resolve(root, 'dist/chrome-extension')) {
  const { productName } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  await mkdir(outdir, { recursive: true });
  await Promise.all([
    build({
      entryPoints: { background: resolve(plugin, 'background.ts'), popup: resolve(plugin, 'popup.ts'), options: resolve(plugin, 'options.ts') },
      bundle: true, outdir, platform: 'browser', format: 'esm', target: 'chrome125',
    }),
    ...files.map(file => copyFile(resolve(plugin, file), resolve(outdir, file))),
    copyFile(resolve(root, 'resources/icons/logo.png'), resolve(outdir, 'icon.png')),
    ...Object.entries(translations).map(async ([language, entries]) => {
      const directory = resolve(outdir, '_locales', language);
      await mkdir(directory, { recursive: true });
      const messages = Object.fromEntries(Object.entries(entries).map(([key, message]) =>
        [key, { message: key === 'extensionName' ? productName + ' ' + message : message }]));
      await writeFile(resolve(directory, 'messages.json'), JSON.stringify(messages, null, 2));
    }),
  ]);
}
