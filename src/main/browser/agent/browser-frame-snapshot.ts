import type { Debugger, Event, WebContents } from 'electron';

import { isBrowserAuthenticationAuthority } from '../authentication/browserTransportRequests.js';
import { embeddedBrowserAddress } from '../browser-network-policy.js';
import { acquireBrowserDebugger } from './browser-debugger.js';
import { type BrowserFrameAxNode, projectBrowserFrameAx } from './browser-frame-ax.js';
import { type FrameControlDescription, type FrameControlPoint, type FrameControlProbe, probeBrowserFrameControl } from './browser-frame-control.js';

type NativeFrame = { id: string; loaderId: string; url: string; urlFragment?: string; securityOrigin?: string; unreachableUrl?: string };
type FrameTree = { frame: NativeFrame; childFrames?: FrameTree[] };
type FrameSelector = { frame: string; frameOrigin: string };
type Context = { page: WebContents; current(): boolean };
type Remote = <T>(method: string, params?: object) => Promise<T>;

export type ApprovedBrowserFrame = FrameSelector & {
  ownerId: number;
  parentId: string;
  parentDocument: string;
  parentOrigin: string;
  frameId: string;
  documentId: string;
  documentAddress: string;
};

export type BrowserFrameInteraction = FrameSelector &
  ({ selector: string; label?: never } | { selector?: never; label: string }) &
  ({ action: 'click' } | { action: 'fill'; text: string });

const frameInteractionApproval = Symbol('frameInteractionApproval');
export type ApprovedBrowserFrameInteraction = Readonly<{
  parentOrigin: string;
  controlKind: FrameControlDescription['kind'];
  label: string;
  destination?: string;
  [frameInteractionApproval]: { frame: ApprovedBrowserFrame; intent: string; controlId: number; signature: string };
}>;

const worldName = 'browser-frame-observation';
const commandTimeout = 1500;
const attachingChildren = new WeakSet<WebContents>();
const signInAddress = /(?:^|[./_-])(?:sso|saml|oidc|oauth2?|auth(?:enticate|entication)?|sign[-_]?in|log[-_]?in|authorize|mfa)(?:[./_-]|$)/i;
const signInParameter = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|samlresponse|samlrequest|password|one[_-]?time[_-]?code|otp)$/i;

function staleFrame() {
  return Object.assign(new Error('The approved browser iframe or document is no longer available.'), { code: 'BROWSER_NOT_DISPATCHED' });
}

function privateFrame() {
  return Object.assign(new Error('This embedded document is unavailable for assistant browsing.'), { code: 'BROWSER_UNSUPPORTED_ACTION' });
}

export function browserFrameOrigin(value: unknown) {
  const address = embeddedBrowserAddress(value);
  if (!address || address.length > 512) return;
  const url = new URL(address);
  if (url.href === url.origin + '/') return url.origin;
}

function send<T>(session: Debugger, method: string, params?: object, sessionId?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    session.sendCommand(method, params, sessionId) as Promise<T>,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(staleFrame()), commandTimeout); }),
  ]).finally(() => clearTimeout(timer));
}

// Serialized with only the quoted CSS selector. The matched element stays in the isolated world.
function locateVisibleCrossOriginIframe(selector: string, point?: FrameControlPoint) {
  const matches = document.querySelectorAll(selector);
  const frame = matches[0];
  if (matches.length !== 1 || !(frame instanceof HTMLIFrameElement) || frame.contentDocument ||
      frame.closest('[inert],[hidden],[aria-hidden=true]') ||
      !frame.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return null;
  const box = frame.getBoundingClientRect();
  const left = Math.max(0, box.left);
  const right = Math.min(innerWidth, box.right);
  const top = Math.max(0, box.top);
  const bottom = Math.min(innerHeight, box.bottom);
  if (right <= left || bottom <= top || document.elementFromPoint((left + right) / 2, (top + bottom) / 2) !== frame)
    return null;
  if (point) {
    if (Math.abs(frame.offsetWidth - box.width) > 1 || Math.abs(frame.offsetHeight - box.height) > 1 ||
        frame.clientWidth !== point.width || frame.clientHeight !== point.height) return null;
    for (let current: HTMLElement | null = frame; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.perspective !== 'none' || style.scale !== 'none' || style.rotate !== 'none') return null;
      if (style.transform !== 'none') {
        const transform = new DOMMatrixReadOnly(style.transform);
        if (!transform.is2D || transform.a !== 1 || transform.d !== 1 || transform.b !== 0 || transform.c !== 0) return null;
      }
    }
    if (document.elementFromPoint(box.left + frame.clientLeft + point.x, box.top + frame.clientTop + point.y) !== frame)
      return null;
  }
  return frame;
}

// The frame probe reads only the document identity and the presence of sensitive controls.
function inspectFrameDocument() {
  if (document.readyState === 'loading' || !document.body) return null;
  const sensitive = /password|passcode|credential|secret|token|one[-_ ]?time|\botp\b|\bpin\b|verification|credit[-_ ]?card|\bcc[-_]|\bcvv\b|密码|口令|验证码|密钥|安全码|卡号/i;
  const scopes: (Document | ShadowRoot)[] = [document];
  let visited = 0;
  for (const scope of scopes) {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
    for (let element = walker.nextNode() as Element | null; element; element = walker.nextNode() as Element | null) {
      if (++visited > 4000 || scopes.length > 20) return null;
      if (element.shadowRoot) scopes.push(element.shadowRoot);
      if (element.matches('input, textarea, [contenteditable], [role=textbox]') &&
          (element.matches('input[type=password]') || sensitive.test([
            element.getAttribute('autocomplete'), element.getAttribute('name'), element.getAttribute('id'),
            element.getAttribute('placeholder'), element.getAttribute('aria-label'),
          ].join(' ')))) return null;
    }
  }
  return { origin: window.origin, address: location.href };
}

async function createWorld(remote: Remote, frameId: string) {
  const result = await remote<{ executionContextId?: number }>('Page.createIsolatedWorld', {
    frameId, worldName, grantUniveralAccess: false,
  });
  if (!Number.isSafeInteger(result.executionContextId)) throw staleFrame();
  return result.executionContextId!;
}

async function locateParentFrame(remote: Remote, parent: string, selector: string, assertCurrent: () => void, point?: FrameControlPoint) {
  const contextId = await createWorld(remote, parent);
  assertCurrent();
  const evaluated = await remote<{ exceptionDetails?: unknown; result?: { objectId?: string } }>('Runtime.evaluate', {
    contextId, expression: '(' + locateVisibleCrossOriginIframe.toString() + ')(...' + JSON.stringify([selector, point]) + ')',
  });
  const objectId = evaluated.result?.objectId;
  if (!objectId || evaluated.exceptionDetails) throw staleFrame();
  try {
    assertCurrent();
    const { node } = await remote<{ node?: { nodeName?: string; frameId?: string; backendNodeId?: number } }>(
      'DOM.describeNode', { objectId, depth: 0 },
    );
    if (node?.nodeName !== 'IFRAME' || !node.frameId || !Number.isSafeInteger(node.backendNodeId)) throw staleFrame();
    return { frameId: node.frameId, ownerId: node.backendNodeId! };
  } finally {
    await remote('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

function matchDocument(frame: NativeFrame | undefined, expectedOrigin: string) {
  if (!frame || !frame.id || !frame.loaderId || frame.unreachableUrl || !embeddedBrowserAddress(frame.url)) throw staleFrame();
  const url = new URL(frame.url);
  if (url.origin !== expectedOrigin || frame.securityOrigin !== expectedOrigin) throw staleFrame();
  if (isBrowserAuthenticationAuthority(url.href) || signInAddress.test(url.hostname + url.pathname) ||
      [...url.searchParams.keys()].some(key => signInParameter.test(key))) throw privateFrame();
  return frame;
}

function sameFrame(left: ApprovedBrowserFrame, right: ApprovedBrowserFrame) {
  return left.ownerId === right.ownerId && left.parentId === right.parentId && left.parentDocument === right.parentDocument &&
    left.frameId === right.frameId && left.documentId === right.documentId && left.documentAddress === right.documentAddress;
}

function documentAddress(frame: NativeFrame) {
  return frame.url.includes('#') ? frame.url : frame.url + (frame.urlFragment ?? '');
}

async function withBrowserFrame<T>(context: Context, target: FrameSelector, visit: (frame: ApprovedBrowserFrame,
  command: Remote, assertCurrent: () => void, verifyFrame: (point?: FrameControlPoint) => Promise<void>) => Promise<T> | T,
  dispatch = false) {
  const { page } = context;
  if (page.isDestroyed() || !context.current()) throw staleFrame();
  const lease = acquireBrowserDebugger(page);
  const { session } = lease;
  let navigated = false;
  let inspected = false;
  let autoAttached = false;
  let stopListening: (() => void) | undefined;
  let attachTimer: ReturnType<typeof setTimeout> | undefined;
  const onNavigation = () => { navigated = true; };
  page.on('did-start-navigation', onNavigation);
  function assertCurrent() {
    if (navigated || !lease.active() || !context.current()) throw staleFrame();
  }
  const main: Remote = (method, params) => send(session, method, params);
  try {
    const root = (await main<{ frameTree: FrameTree }>('Page.getFrameTree')).frameTree;
    assertCurrent();
    const rootAddress = root?.frame?.url && embeddedBrowserAddress(root.frame.url);
    if (!rootAddress || !root.frame.id || !root.frame.loaderId || new URL(rootAddress).origin === target.frameOrigin) throw staleFrame();
    const owner = await locateParentFrame(main, root.frame.id, target.frame, assertCurrent);
    assertCurrent();
    let remote = main;
    let candidate = root.childFrames?.find(child => child.frame.id === owner.frameId)?.frame;
    if (!candidate) {
      // Chromium exposes a site-isolated child through tab-scoped auto-attachment.
      // Issue child commands only to the session matching the approved native frame.
      if (attachingChildren.has(page)) throw staleFrame();
      attachingChildren.add(page);
      autoAttached = true;
      const waitForExactChild = new Promise<string>((resolve, reject) => {
        const attached = (_event: Event, method: string, value: unknown, issuer?: string) => {
          if (issuer || method !== 'Target.attachedToTarget' || !value || typeof value !== 'object') return;
          const child = value as { targetInfo?: { type?: string; targetId?: string }; sessionId?: string };
          if (child.targetInfo?.type === 'iframe' && child.targetInfo.targetId === owner.frameId && child.sessionId)
            resolve(child.sessionId);
        };
        session.on('message', attached);
        stopListening = () => session.off('message', attached);
        attachTimer = setTimeout(() => reject(staleFrame()), commandTimeout);
      });
      const [sessionId] = await Promise.all([
        waitForExactChild,
        main('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
          filter: [{ type: 'iframe', exclude: false }, { exclude: true }] }),
      ]);
      assertCurrent();
      remote = (method, params) => send(session, method, params, sessionId);
      candidate = (await remote<{ frameTree: FrameTree }>('Page.getFrameTree')).frameTree?.frame;
    }
    assertCurrent();
    const frame = matchDocument(candidate, target.frameOrigin);
    if (frame.id !== owner.frameId) throw staleFrame();
    const approved = { ...target, ...owner, parentId: root.frame.id, parentDocument: root.frame.loaderId,
      parentOrigin: new URL(rootAddress).origin,
      documentId: frame.loaderId, documentAddress: documentAddress(frame) };
    async function verifyFrame(point?: FrameControlPoint) {
      assertCurrent();
      const again = await locateParentFrame(main, root.frame.id, target.frame, assertCurrent, point);
      const latest = (await remote<{ frameTree: FrameTree }>('Page.getFrameTree')).frameTree;
      const final = matchDocument(remote === main ? latest.childFrames?.find(child => child.frame.id === owner.frameId)?.frame
        : latest.frame, target.frameOrigin);
      assertCurrent();
      if (again.frameId !== owner.frameId || again.ownerId !== owner.ownerId || final.id !== frame.id ||
          final.loaderId !== frame.loaderId || documentAddress(final) !== approved.documentAddress) throw staleFrame();
    }
    const output = await visit(approved, remote, assertCurrent, verifyFrame);
    if (!dispatch) {
      await verifyFrame();
      inspected = true;
    }
    return output;
  } catch (error) {
    if (error instanceof Error && 'code' in error &&
        (error.code === 'BROWSER_NOT_DISPATCHED' || error.code === 'BROWSER_UNSUPPORTED_ACTION')) throw error;
    throw staleFrame();
  } finally {
    clearTimeout(attachTimer);
    stopListening?.();
    try {
      if (autoAttached && lease.active()) await main('Target.setAutoAttach', {
        autoAttach: false, waitForDebuggerOnStart: false, flatten: true,
      }).catch(() => {});
      if (inspected) assertCurrent();
    } finally {
      if (autoAttached) attachingChildren.delete(page);
      page.off('did-start-navigation', onNavigation);
      lease.release();
    }
  }
}

export function prepareBrowserFrameSnapshot(context: Context, target: FrameSelector) {
  return withBrowserFrame(context, target, frame => frame);
}

export function readBrowserFrameSnapshot(context: Context, approved: ApprovedBrowserFrame,
  options: Parameters<typeof projectBrowserFrameAx>[2]) {
  const target = { frame: approved.frame, frameOrigin: approved.frameOrigin };
  return withBrowserFrame(context, target, async (frame, remote, assertCurrent) => {
    if (!sameFrame(frame, approved)) throw staleFrame();
    const world = await createWorld(remote, frame.frameId);
    assertCurrent();
    async function checkPrivacy() {
      const { result, exceptionDetails } = await remote<{
        result?: { value?: { origin?: string; address?: string } }; exceptionDetails?: unknown;
      }>('Runtime.evaluate', {
        contextId: world, expression: '(' + inspectFrameDocument.toString() + ')()', returnByValue: true,
      });
      assertCurrent();
      if (exceptionDetails || result?.value?.origin !== approved.frameOrigin || result.value.address !== frame.documentAddress)
        throw privateFrame();
    }
    await checkPrivacy();
    const { nodes } = await remote<{ nodes?: BrowserFrameAxNode[] }>('Accessibility.getFullAXTree', { frameId: frame.frameId, depth: 14 });
    assertCurrent();
    await checkPrivacy();
    if (!Array.isArray(nodes) || !nodes.length || nodes.length > 4000) throw privateFrame();
    return { origin: approved.frameOrigin, accessibility: projectBrowserFrameAx(nodes, frame.frameId, options) };
  });
}

const inspectDocumentSource = '(' + inspectFrameDocument.toString() + ')';
const probeControlSource = '(' + probeBrowserFrameControl.toString() + ')';
type ControlResult<T> = { result?: { objectId?: string; value?: T }; exceptionDetails?: unknown };

async function withFrameControl<T>(frame: ApprovedBrowserFrame, intent: BrowserFrameInteraction, remote: Remote,
  assertCurrent: () => void, visit: (probe: FrameControlProbe, controlId: number, objectId: string) => Promise<T>) {
  const probe: FrameControlProbe = { origin: frame.frameOrigin, address: frame.documentAddress, action: intent.action,
    selector: intent.selector, label: intent.label };
  const contextId = await createWorld(remote, frame.frameId);
  assertCurrent();
  const located = await remote<ControlResult<never>>('Runtime.evaluate', {
    contextId, expression: probeControlSource + '(' + JSON.stringify(probe) + ',' + inspectDocumentSource + ')',
  });
  const objectId = located.result?.objectId;
  if (!objectId || located.exceptionDetails) throw staleFrame();
  try {
    assertCurrent();
    const { node } = await remote<{ node?: { backendNodeId?: number } }>('DOM.describeNode', { objectId, depth: 0 });
    assertCurrent();
    if (!node?.backendNodeId || !Number.isSafeInteger(node.backendNodeId)) throw staleFrame();
    return await visit(probe, node.backendNodeId, objectId);
  } finally {
    await remote('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

function runControlProbe<T>(remote: Remote, objectId: string, probe: FrameControlProbe) {
  return remote<ControlResult<T>>('Runtime.callFunctionOn', {
    objectId, arguments: [{ value: probe }], returnByValue: true,
    functionDeclaration: 'function (probe) { return ' + probeControlSource + '(probe,' + inspectDocumentSource + ',this); }',
  });
}

function interactionIdentity(intent: BrowserFrameInteraction) {
  return JSON.stringify([intent.action, intent.frame, intent.frameOrigin, intent.selector, intent.label,
    intent.action === 'fill' ? intent.text : undefined]);
}

const selectorSegment = /^(?:(?:[a-z][a-z\d-]*)?(?:[.#]-?[_\p{L}][_\p{L}\p{N}\p{M}-]*){1,3}|[a-z][a-z\d-]*)?(?::nth-(?:child|of-type)\([1-9]\d{0,2}\))?$/iu;

export function isBrowserFrameSelector(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 300 && value.split('>').every(segment =>
    segment.trim().length > 0 && selectorSegment.test(segment.trim()));
}

async function describeFrameControl(remote: Remote, objectId: string, probe: FrameControlProbe) {
  const { result, exceptionDetails } = await runControlProbe<FrameControlDescription>(remote, objectId, probe);
  if (exceptionDetails || !result?.value?.signature || !result.value.label) throw staleFrame();
  return result.value;
}

export function prepareBrowserFrameInteraction(context: Context, intent: BrowserFrameInteraction) {
  if (!isBrowserFrameSelector(intent.frame) || (intent.selector !== undefined && !isBrowserFrameSelector(intent.selector))) throw staleFrame();
  const target = { frame: intent.frame, frameOrigin: intent.frameOrigin };
  return withBrowserFrame(context, target, (frame, remote, assertCurrent, verifyFrame) =>
    withFrameControl<ApprovedBrowserFrameInteraction>(frame, intent, remote, assertCurrent, async (probe, controlId, objectId) => {
      const description = await describeFrameControl(remote, objectId, probe);
      await verifyFrame(description.point);
      return { parentOrigin: frame.parentOrigin, controlKind: description.kind, label: description.label,
        destination: description.destination,
        [frameInteractionApproval]: { frame, intent: interactionIdentity(intent), controlId, signature: description.signature } };
    }));
}

export async function executeBrowserFrameInteraction(context: Context, intent: BrowserFrameInteraction,
  approved: ApprovedBrowserFrameInteraction) {
  const record = approved[frameInteractionApproval];
  if (!record || record.intent !== interactionIdentity(intent)) throw staleFrame();
  const target = { frame: intent.frame, frameOrigin: intent.frameOrigin };
  let attempted = false;
  let dispatched = false;
  try {
    await withBrowserFrame(context, target, async (frame, remote, assertCurrent, verifyFrame) => {
      if (!sameFrame(frame, record.frame)) throw staleFrame();
      await withFrameControl(frame, intent, remote, assertCurrent, async (probe, controlId, objectId) => {
        if (controlId !== record.controlId) throw staleFrame();
        const description = await describeFrameControl(remote, objectId, probe);
        if (description.signature !== record.signature) throw staleFrame();
        await verifyFrame(description.point);
        assertCurrent();
        attempted = true;
        const { result, exceptionDetails } = await runControlProbe<'dispatched' | 'rejected'>(remote, objectId, {
          ...probe, approval: { signature: record.signature, point: description.point, expires: Date.now() + commandTimeout,
            text: intent.action === 'fill' ? intent.text : undefined },
        });
        if (exceptionDetails) throw staleFrame();
        if (result?.value === 'rejected') attempted = false;
        if (result?.value !== 'dispatched') throw staleFrame();
        dispatched = true;
      });
    }, true);
  } catch (error) {
    if (!attempted) throw error;
    if (!dispatched) throw Object.assign(new Error('The iframe may have received the action. Check the page before trying again.'),
      { code: 'TOOL_OUTCOME_UNKNOWN' });
  }
  return { action: intent.action, status: 'dispatched' as const };
}
