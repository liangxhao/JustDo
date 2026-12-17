import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const plugin = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(plugin, '../../..');
const overlay = resolve(plugin, 'conversation-overlay');

const translations = {
  en: {
    extensionDescription: 'Chat in the Chrome side panel and let the assistant use pages you share.',
    share: 'Share this tab',
    unshare: 'Stop sharing',
    pause: 'Pause this tab',
    resume: 'Resume sharing',
  },
  zh_CN: {
    extensionDescription: '在 Chrome 侧栏对话，并授权助手使用指定网页。',
    share: '共享此标签页',
    unshare: '停止共享',
    pause: '暂停此标签页',
    resume: '恢复共享',
  },
};

async function copyOverlay(outdir, productName, version) {
  const entries = await readdir(overlay, { withFileTypes: true, recursive: true });
  await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const file = resolve(entry.parentPath, entry.name);
    const name = relative(overlay, file);
    if (name === 'chrome-assistant.js' || name === 'web-launch-content.js') return;
    const destination = resolve(outdir, name);
    await mkdir(dirname(destination), { recursive: true });
    const source = await readFile(file, 'utf8');
    await writeFile(destination, source
      .replaceAll('__PRODUCT_NAME__', productName)
      .replaceAll('__BUNDLED_DESKTOP_VERSION__', JSON.stringify(version))
      .replaceAll('../../contracts/webLaunch.ts', './web-launch-contract.js'));
  }));
}

function extensionId(key) {
  return [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)]
    .map(character => String.fromCharCode(97 + Number.parseInt(character, 16))).join('');
}

export async function assembleChromeExtension(outdir = resolve(root, 'dist/chrome-extension'), {
  nativeHost = 'development',
} = {}) {
  if (nativeHost !== 'development' && nativeHost !== 'packaged') throw new Error('Unknown Chrome Native Host target');
  const { productName, version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const { key } = JSON.parse(await readFile(resolve(plugin, 'manifest.json'), 'utf8'));
  const chromeId = extensionId(key);
  const common = { bundle: true, platform: 'browser', target: 'chrome125', legalComments: 'eof' };
  await mkdir(resolve(outdir, 'modules'), { recursive: true });
  await mkdir(resolve(outdir, 'icons'), { recursive: true });
  await Promise.all([
    build({
      ...common,
      entryPoints: { background: resolve(plugin, 'background.ts') },
      outdir,
      format: 'esm',
      define: {
        __CHROME_NATIVE_HOST__: JSON.stringify(nativeHost === 'packaged'
          ? 'com.browser_control.harness' : 'com.browser_control.harness_dev'),
        __BUNDLED_DESKTOP_VERSION__: JSON.stringify(version),
      },
    }),
    ...['web-launch-content.js', 'chrome-assistant.js'].map(name => build({
      ...common,
      entryPoints: [resolve(overlay, name)],
      outfile: resolve(outdir, name),
      format: 'iife',
      define: { __CHROME_ASSISTANT_EXTENSION_ID__: JSON.stringify(chromeId) },
    })),
    build({
      ...common,
      entryPoints: {
        'web-launch-contract': resolve(plugin, 'contracts/webLaunch.ts'),
        'sidepanel-file-icons': resolve(root, 'src/renderer/chrome/chat/file-icons.tsx'),
        'sidepanel-file-links': resolve(root, 'src/renderer/chrome/chat/file-links.ts'),
        'sidepanel-markdown': resolve(plugin, 'scripts/chrome-extension-markdown-entry.mjs'),
        'sidepanel-questions': resolve(root, 'src/renderer/chrome/questions/chrome-question-panel.tsx'),
      },
      outdir: resolve(outdir, 'modules'),
      format: 'esm',
      minify: true,
      define: { 'process.env.NODE_ENV': '"production"' },
    }),
    copyOverlay(outdir, productName, version),
    copyFile(resolve(plugin, 'manifest.json'), resolve(outdir, 'manifest.json')),
    copyFile(resolve(root, 'resources/icons/logo.png'), resolve(outdir, 'icon.png')),
    ...[16, 32, 48, 128].map(size =>
      copyFile(resolve(plugin, 'icons', 'icon' + size + '.png'), resolve(outdir, 'icons', 'icon' + size + '.png'))),
    ...Object.entries(translations).map(async ([language, entries]) => {
      const directory = resolve(outdir, '_locales', language);
      await mkdir(directory, { recursive: true });
      const messages = Object.fromEntries(Object.entries({ extensionName: productName, ...entries })
        .map(([key, message]) => [key, { message }]));
      await writeFile(resolve(directory, 'messages.json'), JSON.stringify(messages, null, 2));
    }),
  ]);
}
