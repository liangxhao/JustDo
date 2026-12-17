import type { WebContents } from 'electron';

import type { AnnotationPoint, BrowserAnnotationElement, BrowserAnnotationFrame } from '../../shared/browser/browser-annotation.js';
import { webAddress } from '../../shared/network/web-address.js';
import { screenshot } from './recording/browser-evidence.js';

export interface BrowserAnnotationPage { web: WebContents; scope: string }

interface AnnotationSession extends BrowserAnnotationPage {
  id: string;
  revision: number;
  url: string;
}

// Executed only in the isolated browser world. Only a user-selected, visible,
// top-level element's bounded display attributes, geometry and styles leave it.
function describe(point: AnnotationPoint, expectedUrl: string): BrowserAnnotationElement | undefined {
  if (location.href !== expectedUrl || !innerWidth || !innerHeight) return;
  const privateContent = 'iframe, frame, embed, object, input, textarea, select, option, [contenteditable], [role="textbox"], [inert]';
  const node = document.elementFromPoint(Math.min(innerWidth - 1, point.x * innerWidth), Math.min(innerHeight - 1, point.y * innerHeight));
  if (!(node instanceof Element) || node === document.body || node === document.documentElement || node.closest(privateContent)) return;
  const { left, top, right, bottom } = node.getBoundingClientRect();
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const width = Math.min(innerWidth, right) - x;
  const height = Math.min(innerHeight, bottom) - y;
  if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) ||
      ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
  const clean = (value: string | null, max: number) => (value ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max);
  const segments: string[] = [];
  for (let parent: Element | null = node; parent && parent !== document.body && segments.length < 5; parent = parent.parentElement) {
    const tag = parent.localName;
    if (parent.id && parent.id.length <= 64) {
      segments.unshift(tag + '#' + CSS.escape(parent.id));
      break;
    }
    const firstClass = parent.classList.item(0);
    let index = 1;
    let checks = 0;
    let peer = parent.previousElementSibling;
    for (; peer && checks < 300; peer = peer.previousElementSibling, checks++) {
      if (peer.localName === tag) index++;
    }
    const cssClass = firstClass && firstClass.length <= 48 ? '.' + CSS.escape(firstClass) : '';
    segments.unshift(tag + cssClass + (peer ? '' : ':nth-of-type(' + index + ')'));
  }
  const snippets: string[] = [];
  let children = 0;
  for (let child = node.firstChild; child && children < 8; child = child.nextSibling, children++) {
    if (child.nodeType === Node.TEXT_NODE && child.nodeValue) snippets.push(child.nodeValue.slice(0, 96));
  }
  const text = snippets.join(' ');
  const style = getComputedStyle(node);
  return {
    rect: { x: x / innerWidth, y: y / innerHeight, width: width / innerWidth, height: height / innerHeight },
    tag: clean(node.localName, 40), name: clean(node.getAttribute('aria-label') || node.getAttribute('title') || text, 120),
    role: clean(node.getAttribute('role'), 40), selector: clean(segments.join(' > '), 420),
    color: clean(style.color, 40), background: clean(style.backgroundColor, 40),
    font: clean(style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily, 120),
  };
}

function point(input: unknown): AnnotationPoint | undefined {
  const value = input as Partial<AnnotationPoint> | null;
  if (!value || typeof value.x !== 'number' || typeof value.y !== 'number' ||
      !Number.isFinite(value.x) || !Number.isFinite(value.y) || value.x < 0 || value.x > 1 || value.y < 0 || value.y > 1) return;
  return { x: value.x, y: value.y };
}

export function browserAnnotation(current: (id: string, requireVisible: boolean) => BrowserAnnotationPage | undefined) {
  let selected: AnnotationSession | undefined;
  let sequence = 0;
  function valid(target: AnnotationSession, requireVisible: boolean) {
    const page = current(target.id, requireVisible);
    return selected === target && page?.web === target.web && page.scope === target.scope &&
      !page.web.isDestroyed() && !page.web.isLoadingMainFrame() && page.web.getURL() === target.url;
  }
  return {
    active: () => !!selected,
    clear() { selected = undefined; },
    async start(id: unknown): Promise<BrowserAnnotationFrame | undefined> {
      if (typeof id !== 'string' || selected) return;
      const page = current(id, true);
      if (!page || page.web.isDestroyed() || page.web.isLoadingMainFrame()) return;
      const url = webAddress(page.web.getURL());
      if (!url) return;
      const target = { ...page, id, revision: ++sequence, url };
      selected = target;
      let kept = false;
      try {
        const frame = await screenshot(page.web, () => valid(target, true));
        if (!frame || !valid(target, true)) return;
        const address = new URL(url);
        const result = {
          revision: target.revision, image: 'data:image/jpeg;base64,' + frame.toString('base64'),
          address: (address.origin + address.pathname).slice(0, 512),
          title: page.web.getTitle().replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 120),
        };
        kept = true;
        return result;
      } catch {
        return;
      } finally {
        if (!kept && selected === target) selected = undefined;
      }
    },
    async inspect(id: unknown, input: unknown): Promise<BrowserAnnotationElement | undefined> {
      const target = selected;
      const request = input as { revision?: unknown; point?: unknown } | null;
      const location = point(request?.point);
      if (!target || id !== target.id || request?.revision !== target.revision || !location || !valid(target, false)) return;
      try {
        const result: BrowserAnnotationElement | undefined = await target.web.executeJavaScriptInIsolatedWorld(1004, [{
          code: '(' + describe.toString() + ')(' + JSON.stringify(location) + ',' + JSON.stringify(target.url) + ')',
        }], false);
        if (valid(target, false)) return result;
      } catch { return; }
    },
    end(id: unknown, revision: unknown) {
      if (selected && id === selected.id && revision === selected.revision) selected = undefined;
    },
  };
}
