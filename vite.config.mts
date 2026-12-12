import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { build as viteBuild, defineConfig } from 'vite';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';

import packageJson from './package.json' with { type: 'json' };
import { reactHooksRefreshPlugin } from './scripts/build/vite-react-hooks-refresh.mjs';
import { startupPresentationPlugin } from './scripts/build/startupPresentationPlugin.mjs';
import applicationLicenses from './scripts/packaging/application-license-assets.cjs';
import browserAuthenticationConfig from './scripts/packaging/browser-authentication-config.cjs';
import { appPluginAssetsPlugin } from './scripts/plugins/vite-app-plugin-assets.mjs';

// https://vitejs.dev/config/
const devPort = Number(process.env.JUSTDO_DEV_SERVER_PORT || packageJson.devServer.port);
const isProductionBuild = process.env.NODE_ENV !== 'development';
const projectRoot = import.meta.dirname;
const rendererRoot = path.join(projectRoot, 'src/renderer');
const dependencyRoot = path.dirname(fs.realpathSync(path.join(projectRoot, 'node_modules/react')));
const { createApplicationLicensePlugin } = applicationLicenses;
const { BROWSER_AUTHENTICATION_BUILD_FILE, BROWSER_AUTHENTICATION_EXECUTABLE } = browserAuthenticationConfig;
const escapedProductName = packageJson.productName.replace(
  /[&<>"']/g,
  character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
    character,
);
const productNameHtml = {
  name: 'product-name-html',
  transformIndexHtml(html: string) {
    return html.replaceAll('%PRODUCT_NAME%', escapedProductName);
  },
};

export default defineConfig({
  root: rendererRoot,
  envDir: projectRoot,
  plugins: [
    appPluginAssetsPlugin(projectRoot),
    productNameHtml,
    startupPresentationPlugin(rendererRoot),
    createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'renderer' }),
    reactHooksRefreshPlugin(projectRoot),
    react(),
    {
      name: 'repair-mode-assets',
      apply: 'build',
      async closeBundle() {
        await viteBuild({
          configFile: false,
          root: rendererRoot,
          base: './',
          publicDir: false,
          plugins: [
            productNameHtml,
            react(),
            createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'repairModeRenderer' }),
          ],
          resolve: { alias: { '@shared': path.join(projectRoot, 'src/shared'), '@': rendererRoot } },
          build: {
            outDir: path.join(projectRoot, 'dist', 'repair-mode'),
            emptyOutDir: true,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { input: path.join(rendererRoot, 'repair-mode.html') },
          },
        });
      },
    },
    electron([
      {
        // 主进程入口文件
        entry: {
          main: 'src/main/main.ts',
          repairProductDatabaseWorker: 'src/main/repair/repairProductDatabaseWorker.ts',
          application: 'src/main/application.ts',
          extensionInventoryWorker: 'src/main/openclaw/config/plugins/extensionInventoryWorker.cjs',
        },
        vite: {
          root: projectRoot,
          resolve: { alias: {
            '@app-plugin/sdk/execution-source': path.join(projectRoot, 'plugins/sdk/app-plugin-sdk/execution-source.ts'),
          } },
          plugins: [
            createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'main' }),
            {
              name: 'browser-authentication-build-config',
              generateBundle() {
                this.emitFile({
                  type: 'asset',
                  fileName: BROWSER_AUTHENTICATION_BUILD_FILE,
                  source: JSON.stringify(BROWSER_AUTHENTICATION_EXECUTABLE),
                });
              },
            },
          ],
          build: {
            sourcemap: !isProductionBuild,
            outDir: 'dist-electron',
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: {
              external: id => {
                const staticExternals = [
                  'electron',
                  'electron-updater',
                  'better-sqlite3',
                  'discord.js',
                  'zlib-sync',
                  '@discordjs/opus',
                  'bufferutil',
                  'utf-8-validate',
                  'node-nim',
                  'nim-web-sdk-ng',
                ];
                if (staticExternals.includes(id)) return true;
                if (
                  id.startsWith('@larksuite/openclaw-lark-tools') ||
                  id.startsWith('@larksuite/openclaw-lark')
                )
                  return true;
                return false;
              },
              checks: {
                pluginTimings: false,
              },
              output: {
                // Keep CJS format (default), but load via ESM loader.mjs
                codeSplitting: true,
                entryFileNames: chunk => chunk.name === 'extensionInventoryWorker' ? '[name].cjs' : '[name].js',
              },
            },
          },
        },
        onstart() {
          // Signal that the main process bundle is ready for electron to load
          fs.writeFileSync('dist-electron/.electron-ready', '');
        },
      },
      {
        // 预加载脚本入口文件
        // Keep the runtime filename stable while grouping preload sources.
        entry: { preload: 'src/main/preload/index.ts' },
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'preload' })],
          build: {
            sourcemap: !isProductionBuild,
            outDir: 'dist-electron',
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: {
              checks: {
                pluginTimings: false,
              },
            },
          },
        },
        onstart() {},
      },
      {
        // 独立图片查看窗口的最小权限预加载脚本
        entry: 'src/main/preload/imagePreviewPreload.ts',
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'imagePreviewPreload' })],
          build: {
            sourcemap: !isProductionBuild,
            outDir: 'dist-electron',
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: {
              checks: {
                pluginTimings: false,
              },
            },
          },
        },
        onstart() {},
      },
      {
        entry: { storageMaintenancePreload: 'src/main/preload/storageMaintenancePreload.ts' },
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'storageMaintenancePreload' })],
          build: {
            outDir: 'dist-electron',
            sourcemap: !isProductionBuild,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
      {
        entry: { repairModePreload: 'src/main/preload/repairModePreload.ts' },
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'repairModePreload' })],
          build: {
            outDir: 'dist-electron',
            sourcemap: !isProductionBuild,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
      {
        // 外部网页 guest 的固定检查桥；不向页面暴露 Node 或 Electron API。
        entry: 'src/main/preload/browserGuestPreload.ts',
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'browserGuestPreload' })],
          build: {
            sourcemap: !isProductionBuild,
            outDir: 'dist-electron',
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
      {
        entry: 'src/main/preload/mediaPlaybackPreload.ts',
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'mediaPlaybackPreload' })],
          build: {
            outDir: 'dist-electron',
            sourcemap: !isProductionBuild,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
      {
        entry: 'src/main/preload/webpageEmbedPreload.ts',
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'webpageEmbedPreload' })],
          build: {
            outDir: 'dist-electron',
            sourcemap: !isProductionBuild,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
      {
        entry: 'src/main/preload/widgetViewerPreload.ts',
        vite: {
          root: projectRoot,
          plugins: [createApplicationLicensePlugin({ repoRoot: projectRoot, scope: 'widgetViewerPreload' })],
          build: {
            outDir: 'dist-electron',
            sourcemap: !isProductionBuild,
            minify: isProductionBuild ? 'esbuild' : false,
            rollupOptions: { checks: { pluginTimings: false } },
          },
        },
        onstart() {},
      },
    ]),
    renderer(),
  ],
  base: process.env.NODE_ENV === 'development' ? '/' : './',
  resolve: {
    alias: {
      '@app-plugin/sdk/execution-source': path.join(projectRoot, 'plugins/sdk/app-plugin-sdk/execution-source.ts'),
      '@shared': path.resolve(projectRoot, './src/shared'),
      '@': path.resolve(projectRoot, './src/renderer'),
      // Use mermaid core build (no dynamic imports, all diagrams statically bundled)
      mermaid: 'mermaid/dist/mermaid.core.mjs',
    },
  },
  build: {
    outDir: path.join(projectRoot, 'dist'),
    emptyOutDir: true,
    sourcemap: !isProductionBuild,
    minify: isProductionBuild ? 'esbuild' : false,
    cssMinify: isProductionBuild ? 'esbuild' : false,
    rollupOptions: {
      input: {
        main: path.join(rendererRoot, 'index.html'),
        storageMaintenance: path.join(rendererRoot, 'storage-maintenance.html'),
        startupBootstrap: path.join(rendererRoot, 'startup-bootstrap.html'),
        imagePreview: path.join(rendererRoot, 'image-preview.html'),
        sessionDiagram: path.join(rendererRoot, 'session-diagram.html'),
        workspace: path.join(rendererRoot, 'workspace.html'),
        widgetViewer: path.join(rendererRoot, 'widget-viewer.html'),
        webpageEmbed: path.join(rendererRoot, 'embed-viewer.html'),
      },
      checks: {
        pluginTimings: false,
      },
    },
  },
  server: {
    port: devPort,
    strictPort: true,
    host: true,
    fs: {
      // Git worktrees may share dependencies through a directory junction.
      // Vite validates resolved paths, so allow only that dependency tree in
      // addition to this worktree instead of allowing the junction's parent.
      allow: [projectRoot, dependencyRoot],
    },
    hmr: {
      port: devPort,
    },
    watch: {
      usePolling: false,
      ignored: ['**/.work/**', '**/vendor/**'],
    },
  },
  optimizeDeps: {
    exclude: ['electron', '@larksuite/openclaw-lark-tools', '@larksuite/openclaw-lark'],
  },
  clearScreen: false,
});
