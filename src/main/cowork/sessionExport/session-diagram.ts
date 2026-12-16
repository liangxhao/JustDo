import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { BrowserWindow, session, type Session } from 'electron';

import {
  sessionExportDiagramLimit, sessionExportDiagramOpening, type SessionExportDiagram,
} from '../../../shared/cowork/session-export.js';
import { mermaidSourceLimit, mermaidSvgLimit } from '../../../shared/markdown/mermaid.js';

const page = resolve(__dirname, 'renderer/session-diagram.html');
const documentUrl = pathToFileURL(page).href;
const assetPrefix = new URL('./assets/', documentUrl).href;
const deadlineMs = 8_000;
const totalSvgLimit = 8 * 1024 * 1024;
const diagramId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const diagramOpening = /<span data-export-diagram="([0-9a-f-]{36})"><\/span><details class="diagram-source" open>/gu;

let partition: Session | undefined;
const allowedContents = new Set<number>();

function rendererSession() {
  if (partition) return partition;
  const isolated = session.fromPartition('session-export-diagram', { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((request, reply) => {
    const owned = request.webContentsId !== undefined && allowedContents.has(request.webContentsId);
    const document = request.resourceType === 'mainFrame' && request.url === documentUrl;
    const asset = request.resourceType === 'script' && request.url.startsWith(assetPrefix) &&
      /^[\w.-]+\.m?js$/u.test(request.url.slice(assetPrefix.length));
    reply({ cancel: !owned || request.method !== 'GET' || !(document || asset) });
  });
  partition = isolated;
  return isolated;
}

async function diagramImages(
  owner: BrowserWindow, diagrams: readonly SessionExportDiagram[], current: () => boolean,
) {
  const images = new Map<string, string>();
  if (!diagrams.length || !current() || owner.isDestroyed()) return images;
  const child = new BrowserWindow({
    show: false,
    width: 1000,
    height: 720,
    webPreferences: {
      session: rendererSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      plugins: false,
      webviewTag: false,
      disableDialogs: true,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  });
  const contents = child.webContents;
  const id = contents.id;
  allowedContents.add(id);
  function close() {
    allowedContents.delete(id);
    if (!child.isDestroyed()) child.destroy();
  }
  owner.once('closed', close);
  contents.once('render-process-gone', close);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());

  let remaining = totalSvgLimit;
  async function render() {
    await child.loadFile(page);
    for (const diagram of diagrams) {
      if (!remaining || !current() || child.isDestroyed() || contents.getURL() !== documentUrl) return;
      const svg: unknown = await contents.executeJavaScript('window.renderSessionDiagram(' + JSON.stringify(diagram.source) + ')');
      if (child.isDestroyed() || typeof svg !== 'string' || svg.length > mermaidSvgLimit ||
          !/^<svg[\s>]/u.test(svg) || !svg.endsWith('</svg>')) continue;
      const bytes = Buffer.byteLength(svg, 'utf8');
      if (bytes > mermaidSvgLimit || bytes > remaining) continue;
      remaining -= bytes;
      images.set(diagram.placeholder, Buffer.from(svg, 'utf8').toString('base64'));
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<void>(done => { timer = setTimeout(done, deadlineMs); });
    await Promise.race([render(), deadline]);
  } catch {
    // A missing or broken renderer leaves every unfinished diagram as source.
  } finally {
    clearTimeout(timer);
    owner.removeListener('closed', close);
    close();
  }
  return images;
}

export async function materializeSessionDiagrams(
  owner: BrowserWindow, content: string, diagrams: readonly SessionExportDiagram[], current: () => boolean,
) {
  const trusted = new Map<string, SessionExportDiagram>();
  for (const diagram of diagrams.slice(0, sessionExportDiagramLimit)) {
    if (diagramId.test(diagram.placeholder) && typeof diagram.source === 'string' &&
        diagram.source.length <= mermaidSourceLimit && content.includes(sessionExportDiagramOpening(diagram.placeholder))) {
      trusted.set(diagram.placeholder, diagram);
    }
  }
  const images = await diagramImages(owner, [...trusted.values()], current).catch(() => new Map<string, string>());
  return content.replace(diagramOpening, (opening, placeholder: string) => {
    if (!trusted.has(placeholder)) return opening;
    const image = images.get(placeholder);
    return image
      ? '<img src="data:image/svg+xml;base64,' + image + '" alt="Mermaid"><details class="diagram-source">'
      : '<details class="diagram-source" open>';
  });
}
