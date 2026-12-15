import { Menu, type BrowserWindow, type WebContents } from 'electron';
import { demoLimit, type BrowserStep } from '../../../shared/browser/browser.js';
import { exchanges, screenshot } from './browser-evidence.js';

// Only visible button and link labels are recorded. Form contents, modifiers,
// cross-frame content and replayable selectors are outside this contract.
function clicked(x: number, y: number): string {
  const element = document.elementFromPoint(x, y);
  if (element?.closest('input, textarea, select, [contenteditable], iframe')) return '';
  const control = element?.closest('a[href], button, [role="button"], [role="link"]');
  return (control?.getAttribute('aria-label') ?? (control instanceof HTMLElement ? control.innerText : '')).slice(0, 200);
}

export function browserDemonstration(options: {
  win: BrowserWindow;
  requests: Electron.WebRequest;
  current(): WebContents | undefined;
  address(url: string): string | undefined;
  publish(): void;
  zh(): boolean;
}) {
  let recording = false;
  let paused = false;
  let steps: BrowserStep[] = [];
  let generation = 0;
  let lastScroll = 0;
  let sequence = 0;
  let lastStep: number | undefined;
  let pictures = false;
  let network = false;
  let capturing = false;
  const images = new Map<number, Buffer>();
  const { win, current, address, publish, zh, requests } = options;
  const measured = exchanges(current, publish, () => ++sequence);
  function invalidate() {
    ++generation;
    lastStep = undefined;
    capturing = false;
    measured.reset();
  }
  function stop() {
    invalidate();
    if (network) {
      requests.onCompleted(null);
      requests.onErrorOccurred(null);
    }
    recording = paused = pictures = network = false;
  }
  function clear() {
    stop();
    images.clear();
    measured.clear();
    steps = [];
    lastScroll = 0;
  }
  function append(kind: BrowserStep['kind'], url: string, text: string) {
    const safe = address(url);
    if (!safe || steps.length >= demoLimit.steps) return;
    const page = new URL(safe);
    const display = (page.origin + page.pathname).slice(0, 512);
    const value = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 400);
    const last = steps.at(-1);
    if ((kind === 'page' || kind === 'scroll') && last?.kind === kind && last.address === display && last.text === value) {
      lastStep = last.id;
      return;
    }
    lastStep = ++sequence;
    steps.push({ id: lastStep, kind, address: display, text: value });
    publish();
    return lastStep;
  }
  async function capture() {
    const web = current();
    if (!web || !recording || paused || !pictures || capturing || images.size >= demoLimit.pictures || steps.length >= demoLimit.steps) return false;
    const url = web.getURL();
    if (!address(url) || web.isLoadingMainFrame()) return false;
    const revision = generation;
    const valid = () => generation === revision && current() === web && !web.isLoadingMainFrame() && web.getURL() === url;
    capturing = true;
    try {
      const result = await screenshot(web, valid);
      if (!result || !valid()) return false;
      const id = append('picture', url, '');
      if (!id) return false;
      images.set(id, result);
      return true;
    } catch { return false; }
    finally { if (revision === generation) capturing = false; }
  }
  function page(web: WebContents) {
    if (recording && !paused && current() === web) append('page', web.getURL(), web.getTitle());
  }
  function bind(web: WebContents) {
    web.on('context-menu', (_event, params) => {
      const text = params.selectionText.trim();
      const url = web.getURL();
      if (!recording || paused || params.isEditable || !text || !address(url) || current() !== web) return;
      const revision = generation;
      Menu.buildFromTemplate([{
        label: zh() ? '将所选文字添加到演示笔记' : 'Add selection to demonstration notes',
        click: () => {
          if (generation === revision && !web.isDestroyed() && current() === web && web.getURL() === url)
            append('note', url, text);
        },
      }]).popup({ window: win });
    });
    web.on('before-mouse-event', (_event, input) => {
      if (!recording || paused || current() !== web) return;
      const url = web.getURL();
      if (!address(url)) return;
      if (input.type === 'mouseWheel' && performance.now() - lastScroll >= 500) {
        lastScroll = performance.now();
        const delta = 'deltaY' in input && typeof input.deltaY === 'number' ? input.deltaY : 0;
        append('scroll', url, delta === 0 ? '' : delta < 0 ? 'up' : 'down');
      } else if (input.type === 'mouseDown' && input.button === 'left') {
        const revision = generation;
        const zoom = web.getZoomFactor();
        void web.executeJavaScriptInIsolatedWorld(1003, [{
          code: '(' + clicked.toString() + ')(' + JSON.stringify(input.x / zoom) + ',' + JSON.stringify(input.y / zoom) + ')',
        }], false).then((title: unknown) => {
          if (recording && revision === generation && !web.isDestroyed() && current() === web &&
              web.getURL() === url && typeof title === 'string' && title.trim()) append('click', url, title);
        }, () => {});
      }
    });
  }
  return {
    bind, page, invalidate, capture, clear,
    isRecording: () => recording,
    state: () => ({ recording, paused, steps, pictures, network, requests: measured.rows }),
    begin(details: Electron.OnBeforeRequestListenerDetails) {
      if (network && !paused && details.resourceType === 'xhr') measured.begin(details, lastStep);
    },
    preview(id: unknown) {
      const image = !recording && typeof id === 'number' && images.get(id);
      return image ? 'data:image/jpeg;base64,' + image.toString('base64') : undefined;
    },
    collect(ids: unknown) {
      if (recording || !images.size || !Array.isArray(ids) || ids.length !== images.size ||
          ![...images.keys()].every((id, i) => ids[i] === id)) return;
      return [...images].map(([id, image]) => ({ name: 'browser-' + id + '.jpg', bytes: Uint8Array.from(image).buffer }));
    },
    act(action: unknown) {
      const item = action as { type?: string; id?: number; pictures?: boolean; network?: boolean };
      if (item?.type === 'start' && !recording && typeof item.pictures === 'boolean' && typeof item.network === 'boolean') {
        invalidate();
        recording = true;
        pictures = item.pictures;
        network = item.network;
        if (network) {
          requests.onCompleted(measured.finish);
          requests.onErrorOccurred(measured.finish);
        }
        const web = current();
        if (web) page(web);
      } else if (action === 'stop' && recording) {
        stop();
      } else if (action === 'pause' && recording && !paused) {
        invalidate();
        paused = true;
      } else if (action === 'resume' && recording && paused) {
        paused = false;
        const web = current();
        if (web) page(web);
      } else if (action === 'clear' && !recording) {
        clear();
      } else if (item?.type === 'remove' && !recording && typeof item.id === 'number') {
        const index = steps.findIndex(step => step.id === item.id);
        if (index >= 0) {
          steps.splice(index, 1);
          images.delete(item.id);
          for (const row of measured.rows) if (row.step === item.id) row.step = undefined;
        } else {
          const requestIndex = measured.rows.findIndex(row => row.id === item.id);
          if (requestIndex < 0) return false;
          measured.rows.splice(requestIndex, 1);
        }
      } else return false;
      publish();
      return true;
    },
  };
}
