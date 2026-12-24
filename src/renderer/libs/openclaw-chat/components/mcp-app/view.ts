import {
  type McpUiHostContext,
  McpUiHostContextSchema,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { resolveMcpAppIcons } from '@shared/plugins/mcpAppIcons';
import type {
  McpAppContentIdentity,
  McpAppContentReference,
} from '@shared/plugins/mcpAppReferences';
import type { McpAppStagedResourcePreview } from '@shared/plugins/mcpAppResourcePreview';
import {
  MCP_APP_SHARED_HEADER,
  MCP_APP_VIEW_READ_ONLY,
  McpAppEvent,
  type McpAppManagedFile,
  McpAppMethod,
  type McpAppModelContext,
  type McpAppPreview,
  mcpAppRecord,
} from '@shared/plugins/mcpApps';
import { html, LitElement, nothing, type PropertyValues, svg } from 'lit';
import { keyed } from 'lit/directives/keyed.js';

import { i18nService } from '@/services/i18n';
import { TOKEN_CONTRACT } from '@/theme/tokens/contract';

import { type McpAppSession, type McpAppSessionView, McpAppViewRecoveryUnavailable } from '../../gateway/mcp-app/mcp-app-session';
import { isNativeAppReference } from '../../pipeline/native-app-reference';
import { isNativeMcpAppPreview, readNativeMcpAppIdentity } from '../../pipeline/native-mcp-app';
import { resolveNativeSandboxUrl } from '../native-widget/host';
import {
  observePresentationSize,
  presentationParent,
  presentationTargetVisible,
} from '../presentation-documents';
import { createMcpAppBridge } from './bridge';
import { prepareMcpAppDownload } from './download';
import { MCP_APP_ICON_STYLE, renderMcpAppIcon } from './icon';
import { MCP_APP_LOADING_STYLE, renderMcpAppLoading } from './loading';
import { connectAppContent, isRecoveredAppPreview, readRecoveredAppContent } from './plugin-content';
import { McpAppFrameTransport } from './transport';

export type ManagedMcpAppOpen = McpAppManagedFile & { takeWorkspace: () => void };

export type McpAppOpenedFile = {
  path: string;
  name: string;
} & (
  | { preview?: undefined; managed?: undefined }
  | { preview: McpAppStagedResourcePreview; managed?: undefined; isCurrent: () => boolean }
  | { preview?: undefined; managed: ManagedMcpAppOpen; isCurrent: () => boolean; signal: AbortSignal }
);

export interface McpAppViewContext {
  apps: McpAppSession;
  sessionKey: string;
  isCurrent: () => boolean;
  canDraft: () => boolean;
  /** The same product workspace, independent of native connection readiness. */
  isLocalExportOwner?: () => boolean;
  /** Live host directory used only to suggest a native Save dialog location. */
  getWorkingDirectory?: () => string | undefined;
  addDraft: (text: string) => Promise<boolean>;
  openFile?: (file: McpAppOpenedFile) => Promise<boolean>;
  addNewDraft?: (text: string, content: unknown[]) => Promise<boolean>;
  refresh?: () => Promise<McpAppViewContext>;
  /** Product display scope only; never used for native authorization. */
  presentationScope?: string;
  /** Rebind an existing workspace view only after the same native incarnation is ready. */
  resume?: () => McpAppViewContext | undefined;
  /** Explicit user reopen for a file snapshot; never an automatic tool replay. */
  reopen?: (signal?: AbortSignal) => Promise<{ context: McpAppViewContext; preview: McpAppPreview }>;
  /** Ready global entries explicitly reviewed to open a new blank editor. */
  reopenBlank?: {
    viewId: string;
    status: () => 'ready' | 'opening' | 'unknown';
    open: (signal: AbortSignal) => Promise<
      { status: 'opened'; context: McpAppViewContext; preview: McpAppPreview }
      | { status: 'unknown' }
    >;
  };
}

const activeViews = new WeakMap<McpAppSession, Map<string, McpAppView>>();
const appViews = new Set<McpAppView>();
type Confirmation = {
  text: string;
  purpose: 'draft' | 'new' | 'file';
  respond: (accepted: boolean) => void;
};
type Resources = {
  apps: McpAppSession;
  viewId: string;
  session: McpAppSessionView;
  controller: AbortController;
  frame?: HTMLIFrameElement;
  dispose?: () => void;
  teardown?: () => Promise<void>;
  update?: () => void;
  refreshContext?: () => Promise<void>;
  flushPresentationUpdates?: () => void;
  checkPresentation?: () => void;
  prepareContext?: (signal?: AbortSignal) => Promise<void>;
  preparingContext?: boolean;
  content?: Readonly<McpAppContentIdentity>;
  ownsReadOnlyNotice?: boolean;
  contentTitle?: string;
  sharedHeader?: boolean;
  retainOnNavigation?: boolean;
  localExport?: { preview: McpAppPreview; owner: () => boolean; ready: () => boolean; connectionLost: boolean };
  stopAuthenticatedContent?: () => void;
};

const STYLE = `
  :host{position:relative;display:block;box-sizing:border-box;width:100%;min-width:0;margin:12px auto;border:1px solid var(${TOKEN_CONTRACT.border},#ddd);border-radius:12px;overflow:hidden;color:var(${TOKEN_CONTRACT['text-primary']},inherit);background:var(${TOKEN_CONTRACT.background},transparent)}
  *{box-sizing:border-box}header{display:flex;align-items:center;gap:8px;min-height:44px;padding:6px 10px;border-bottom:1px solid var(${TOKEN_CONTRACT['border-subtle']},#ddd);font-size:13px}header .title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}svg{display:block;width:16px;height:16px;flex-shrink:0}.app-icon{color:var(${TOKEN_CONTRACT['text-muted']},#888)}
  button{font:inherit;color:inherit;background:transparent;border:1px solid var(${TOKEN_CONTRACT.border},#ddd);border-radius:7px;padding:6px 10px;cursor:pointer;transition:background .15s}button:hover{background:var(${TOKEN_CONTRACT.surface},#f4f4f5)}button:focus-visible{outline:2px solid var(${TOKEN_CONTRACT.primary},#666);outline-offset:2px}button:disabled{opacity:.5;cursor:default}.icon-button{display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;color:var(${TOKEN_CONTRACT['text-secondary']},#666)}.primary{background:var(${TOKEN_CONTRACT.primary},#333);color:var(${TOKEN_CONTRACT['primary-foreground']},#fff);border-color:transparent}.primary:hover{background:var(${TOKEN_CONTRACT['primary-hover']},#555)}
  iframe{display:block;width:100%;border:0;min-height:160px}.status,.notice,.confirmation{padding:12px 14px;font-size:13px;overflow-wrap:anywhere}.status{display:flex;align-items:center;gap:10px}.status>span{flex:1}.notice{font-size:12px;color:var(${TOKEN_CONTRACT['text-secondary']},#666)}.confirmation{border-bottom:1px solid var(${TOKEN_CONTRACT.border},#ddd);background:var(${TOKEN_CONTRACT.surface},#fafafa)}.confirmation p{max-height:180px;overflow:auto;white-space:pre-wrap;margin:10px 0}.actions{display:flex;gap:8px}@media(prefers-reduced-motion:reduce){button{transition:none}}
  ${MCP_APP_LOADING_STYLE}
  header[hidden]{display:none}header .notice{display:inline-flex;padding:0;flex-shrink:0}
  .read-only-icon{display:inline-flex;vertical-align:middle}
  .branding{display:flex;align-items:center;gap:8px;flex:1;min-width:0}.app-icon{display:flex;flex-shrink:0;width:16px;height:16px}
  .host-actions{display:flex;align-items:center;gap:4px;flex-shrink:0}.app-header-space{display:none}
  header[shared]{position:absolute;inset:0 0 auto;z-index:2;height:44px;min-height:44px;gap:4px;padding:6px 8px;border:0;pointer-events:none}
  header[shared] .app-header-space{display:block;flex:0 0 40%;height:100%}
  header[shared] .host-actions,header[shared] .branding,header[shared] .notice{pointer-events:auto;background:var(${TOKEN_CONTRACT.background},#fff)}
  header[shared] .icon-button{width:26px;height:30px}
  ${MCP_APP_ICON_STYLE}
  :host([expanded]){position:fixed;inset:36px 12px 130px;z-index:60;width:auto;max-width:none;margin:0;display:flex;flex-direction:column;background:var(${TOKEN_CONTRACT.background},#fff);box-shadow:0 16px 64px #0002}
  :host([expanded]) .mount{flex:1;min-height:0}:host([expanded]) iframe{height:100%!important}:host([fill-container]){height:100%;max-width:none;margin:0;border:0;border-radius:0;display:flex;flex-direction:column}:host([fill-container]) .mount{flex:1;min-height:0}:host([fill-container]) iframe{height:100%!important}
`;
const icon = (path: string) =>
  svg`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${path}/></svg>`;

export class McpAppView extends LitElement {
  static properties = {
    preview: { attribute: false },
    context: { attribute: false },
    retainPresentation: { type: Boolean },
    loading: { state: true },
    error: { state: true },
    inactive: { state: true },
    expanded: { type: Boolean, reflect: true },
    fillContainer: { type: Boolean, attribute: 'fill-container', reflect: true },
    confirmation: { state: true },
    selection: { state: true },
    closed: { state: true },
  };
  declare preview?: McpAppPreview;
  revealCanvas?: () => void;
  pinPresentation?: () => void;
  presentationVisible?: () => boolean;
  declare retainPresentation: boolean;
  declare context?: McpAppViewContext;
  declare loading: boolean;
  declare error: string;
  declare inactive: boolean;
  declare expanded: boolean;
  declare fillContainer: boolean;
  declare confirmation?: Confirmation;
  declare selection: McpAppModelContext | null;
  declare closed: boolean;
  private resources?: Resources;
  private version = 0;
  private mountKey = 0;
  private modes: Array<'inline' | 'fullscreen'> = ['inline'];
  private mode: 'inline' | 'fullscreen' = 'inline';
  private closing?: Promise<void>;
  private lastSession?: McpAppSessionView;
  private viewRecoveryUnavailable = false;
  private reopening?: AbortController;
  private retryFocusContext?: McpAppViewContext;
  private expansionFocus?: HTMLElement;
  private waitingApps?: McpAppSession;
  private stopWaiting?: () => void;
  private waitingForBinding = false;
  private failedIcons: string[] = [];
  contextCleanupUnconfirmed = false;

  constructor() {
    super();
    this.loading = false;
    this.error = '';
    this.inactive = false;
    this.expanded = false;
    this.fillContainer = false;
    this.retainPresentation = false;
    this.selection = null;
    this.closed = false;
  }

  protected createRenderRoot(): HTMLElement | DocumentFragment {
    const root = this.attachShadow({ mode: 'open' });
    const style = this.ownerDocument.createElement('style');
    style.textContent = STYLE;
    root.append(style);
    this.renderOptions.renderBefore = null;
    return root;
  }

  connectedCallback(): void {
    super.connectedCallback();
    appViews.add(this);
    this.dispatchEvent(
      new CustomEvent(McpAppEvent.ContextRequest, { bubbles: true, composed: true }),
    );
    this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    queueMicrotask(() => {
      if (!this.isConnected) {
        appViews.delete(this);
        this.stopWaiting?.();
        this.stopWaiting = undefined;
        this.waitingApps = undefined;
        this.waitingForBinding = false;
        this.retryFocusContext = undefined;
        this.clear();
      }
    });
  }

  protected willUpdate(_changes: PropertyValues): void {
    if (!this.isConnected) return;
    if (this.resources && !this.loading && this.resources.session.isCurrent())
      this.resources.session.preservePresentation =
        this.shouldPreservePresentation();
    if (this.waitingApps !== this.context?.apps) {
      this.stopWaiting?.();
      this.waitingApps = this.context?.apps;
      this.stopWaiting = this.waitingApps?.subscribe(() => {
        if (this.waitingForBinding && this.waitingApps?.ready) {
          this.waitingForBinding = false;
          this.loading = false;
          this.requestUpdate();
        }
        this.requestUpdate();
      });
      if (this.waitingForBinding && this.waitingApps?.ready) {
        this.waitingForBinding = false;
        this.loading = false;
      }
    }
    if (this.resources) {
      if (this.resources.localExport?.connectionLost) {
        if (!this.ownsLocalExport(this.resources)) this.clear();
      } else if (!this.resources.session.suspended &&
        (!this.resources.session.isCurrent() || !this.context?.isCurrent())) this.clear();
    }
    if (
      !this.resources &&
      !this.loading &&
      !this.error &&
      !this.closed &&
      this.context?.isCurrent() &&
      isNativeMcpAppPreview(this.preview)
    )
      if (!this.context.apps.ready) {
        this.waitingForBinding = true;
        this.loading = true;
      } else void this.load();
  }

  protected updated(): void {
    this.resources?.update?.();
    if (!this.loading && this.retryFocusContext) {
      const context = this.retryFocusContext;
      this.retryFocusContext = undefined;
      const doc = this.ownerDocument;
      if (
        this.error &&
        this.context === context &&
        context.isCurrent() &&
        doc.hasFocus() &&
        !this.shadowRoot?.activeElement &&
        (doc.activeElement === doc.body || doc.activeElement === this)
      ) {
        this.shadowRoot
          ?.querySelector<HTMLButtonElement>('[data-action="retry"]')
          ?.focus({ preventScroll: true });
      }
    }
    this.dispatchEvent(
      new CustomEvent(McpAppEvent.PresentationChanged, { bubbles: true, composed: true }),
    );
  }

  private current(resources: Resources, version: number): boolean {
    return (
      this.isConnected &&
      !this.closed &&
      this.resources === resources &&
      this.version === version &&
      resources.session.isCurrent() &&
      this.context?.isCurrent() === true &&
      !resources.controller.signal.aborted
    );
  }

  private presentationIsVisible(): boolean {
    return (
      this.isConnected &&
      this.ownerDocument.visibilityState !== 'hidden' &&
      presentationTargetVisible(this) &&
      this.presentationVisible?.() !== false
    );
  }

  private visible(): boolean {
    return this.presentationIsVisible() && this.context?.isCurrent() === true;
  }

  private ownsLocalExport(resources: Resources): boolean {
    const local = resources.localExport;
    return !!local && this.isConnected && !this.closed && this.resources === resources &&
      this.preview === local.preview && resources.frame?.isConnected === true && local.owner();
  }

  refreshPresentation(visibilityChanged = true): void {
    this.resources?.checkPresentation?.();
    this.resources?.flushPresentationUpdates?.();
    if (!visibilityChanged) return;
    if (!this.visible()) this.confirmation?.respond(false);
    this.requestUpdate();
  }

  private observeDirectVisibility(changed: () => void): (() => void) | undefined {
    // Message surfaces already receive layout notifications from the manager.
    if (this.presentationVisible) return;
    const doc = this.ownerDocument;
    const owner = doc.defaultView as Window & typeof globalThis;
    const attributes = new owner.MutationObserver(changed);
    const targets = new Set<Element>([this]);
    for (let target = presentationParent(this); target; target = presentationParent(target))
      targets.add(target);
    const options = {
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'open'],
    };
    for (const target of targets) attributes.observe(target, options);
    const transition = (event: Event) => {
      if (targets.has(event.target as Element)) changed();
    };
    doc.addEventListener('transitionend', transition, true);
    return () => {
      attributes.disconnect();
      doc.removeEventListener('transitionend', transition, true);
    };
  }

  private waitForPresentation(resources: Resources): Promise<void> | undefined {
    if (this.visible()) return;
    const { signal } = resources.controller;
    const doc = this.ownerDocument;
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        resources.checkPresentation = undefined;
        size?.disconnect();
        stopVisibility?.();
        doc.removeEventListener('visibilitychange', check);
        signal.removeEventListener('abort', abort);
      };
      const check = () => {
        if (!this.visible()) return;
        cleanup();
        resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      signal.throwIfAborted();
      resources.checkPresentation = check;
      const size = this.presentationVisible ? undefined : observePresentationSize(this, check);
      const stopVisibility = this.observeDirectVisibility(check);
      doc.addEventListener('visibilitychange', check);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  private clear(): void {
    const resources = this.resources;
    this.version++;
    this.cancelReopen();
    this.viewRecoveryUnavailable = false;
    this.resources = undefined;
    this.confirmation?.respond(false);
    this.confirmation = undefined;
    resources?.controller.abort();
    resources?.dispose?.();
    resources?.session.detach();
    resources?.frame?.remove();
    this.loading = false;
    this.expanded = false;
    this.mode = 'inline';
    const map = resources && activeViews.get(resources.apps);
    if (resources && map?.get(resources.viewId) === this) map.delete(resources.viewId);
  }

  private confirm(text: string, purpose: Confirmation['purpose'], signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.closed || !this.visible() || this.confirmation)
      return Promise.resolve(false);
    return new Promise(resolve => {
      const respond = (accepted: boolean) => {
        if (this.confirmation?.respond !== respond) return;
        this.confirmation = undefined;
        signal.removeEventListener('abort', cancel);
        resolve(accepted && !signal.aborted && !this.closed && this.visible());
      };
      const cancel = () => respond(false);
      this.confirmation = {
        text,
        purpose,
        respond,
      };
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  private async draft(content: unknown[], target: 'active' | 'new', signal: AbortSignal): Promise<boolean> {
    const resources = this.resources;
    const version = this.version;
    if (!resources || !this.context?.canDraft() || (target === 'new' && !this.context.addNewDraft))
      return false;
    const text = content
      .map(value => {
        const block = mcpAppRecord(value);
        return typeof block?.text === 'string'
          ? block.text
          : typeof block?.title === 'string'
            ? block.title
            : typeof block?.name === 'string'
              ? block.name
              : (block?.type ?? '');
      })
      .join('\n\n');
    if (
      !text.trim() ||
      text.length > 4000 ||
      /^\s*[!/]/.test(text) ||
      !(await this.confirm(text, target === 'new' ? 'new' : 'draft', signal)) ||
      signal.aborted ||
      resources.preparingContext ||
      !this.current(resources, version) ||
      !this.visible() ||
      !this.context?.canDraft()
    )
      return false;
    if (target === 'new') return this.context.addNewDraft?.(text, content) ?? false;
    if (content.some(value => mcpAppRecord(value)?.type !== 'text')) {
      await resources.session.request(McpAppMethod.UpdateModelContext, { content }, signal);
      void resources.refreshContext?.().catch(() => undefined);
      if (signal.aborted || resources.preparingContext || !this.current(resources, version) ||
        !this.visible() || !this.context?.canDraft())
        return false;
    }
    return this.context.addDraft(text);
  }

  private hostContext(frame: HTMLIFrameElement): McpUiHostContext {
    const root = this.ownerDocument.documentElement;
    const style = this.ownerDocument.defaultView!.getComputedStyle(this);
    const variable = (name: string, fallback: string) =>
      style.getPropertyValue(name).trim() || fallback;
    return McpUiHostContextSchema.parse({
      theme:
        root.classList.contains('dark') || root.dataset.theme?.includes('dark') ? 'dark' : 'light',
      locale: root.lang || i18nService.getLanguage(),
      platform: 'desktop',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      styles: {
        variables: {
          '--color-background-primary': variable(TOKEN_CONTRACT.background, '#ffffff'),
          '--color-text-primary': variable(TOKEN_CONTRACT['text-primary'], '#171717'),
          '--color-text-secondary': variable(TOKEN_CONTRACT['text-secondary'], '#666666'),
          '--color-border-primary': variable(TOKEN_CONTRACT.border, '#dddddd'),
          '--font-sans': style.fontFamily,
        },
      },
      displayMode: this.mode,
      availableDisplayModes: this.modes,
      containerDimensions: {
        width: Math.round(frame.clientWidth),
        height: Math.round(frame.clientHeight),
      },
    });
  }

  private get sharedHeader(): boolean {
    return Boolean(
      this.resources?.sharedHeader &&
      !this.fillContainer &&
      !this.closed &&
      !this.loading &&
      !this.error &&
      !this.confirmation,
    );
  }

  private headerLayout(frame: HTMLIFrameElement) {
    if (!this.sharedHeader) return null;
    const space = this.renderRoot.querySelector('.app-header-space')?.getBoundingClientRect();
    const bounds = frame.getBoundingClientRect();
    if (!space || bounds.width <= 0 || space.width <= 0) return null;
    return {
      height: 44,
      left: Math.max(0, Math.ceil(space.left - bounds.left)),
      right: Math.max(0, Math.ceil(bounds.right - space.right)),
    };
  }

  private async load(): Promise<void> {
    const context = this.context;
    const preview = this.preview;
    if (!this.isConnected || !context?.isCurrent() || !isNativeMcpAppPreview(preview)) return;
    let map = activeViews.get(context.apps);
    if (!map) {
      map = new Map();
      activeViews.set(context.apps, map);
    }
    const active = map.get(preview.viewId);
    if (active?.isConnected && active !== this) {
      this.error = i18nService.t('mcpAppsAlreadyOpen');
      return;
    }
    map.set(preview.viewId, this);
    let session: McpAppSessionView;
    try {
      session = context.apps.bind(preview.viewId, preview.title);
    } catch {
      map.delete(preview.viewId);
      this.error = i18nService.t('mcpAppsUnavailable');
      return;
    }
    const resources: Resources = {
      apps: context.apps,
      viewId: preview.viewId,
      session,
      controller: new AbortController(),
    };
    this.resources = resources;
    this.lastSession = resources.session;
    const stopContext = context.apps.subscribe(change => {
      if (resources.localExport?.connectionLost) {
        if (change === 'invalidate' || !this.ownsLocalExport(resources)) this.clear();
        this.requestUpdate();
        return;
      }
      if (change === 'transport-loss' && resources.localExport?.ready() && this.ownsLocalExport(resources)) {
        resources.localExport.connectionLost = true;
        resources.stopAuthenticatedContent?.();
        this.selection = null;
        this.confirmation?.respond(false);
        this.confirmation = undefined;
        this.requestUpdate();
        return;
      }
      if (!this.loading) resources.session.preservePresentation = this.shouldPreservePresentation();
      if (resources.session.suspended) {
        this.selection = null;
        this.confirmation?.respond(false);
        this.confirmation = undefined;
        if (!this.shouldPreservePresentation()) {
          this.clear();
          this.requestUpdate();
        }
        return;
      }
      if (!this.closed && (!resources.session.isCurrent() || !this.context?.isCurrent())) {
        this.clear();
        this.error = i18nService.t('mcpAppsUnavailable');
        this.requestUpdate();
      }
    });
    resources.dispose = stopContext;
    const version = ++this.version;
    const current = () => this.current(resources, version);
    this.loading = true;
    try {
      const recovered = isRecoveredAppPreview(preview);
      if (recovered && !readRecoveredAppContent(preview, resources.session))
        throw new Error('Recovered MCP App binding changed');
      const payload = await resources.session.view(
        resources.controller.signal,
        readNativeMcpAppIdentity(preview),
        recovered,
      );
      if (!current()) return;
      if (
        typeof payload.html !== 'string' ||
        new TextEncoder().encode(payload.html).byteLength > 6 * 1024 * 1024
      )
        throw new Error('Invalid native MCP App payload');
      const url = resolveNativeSandboxUrl(
        payload,
        resources.session.gatewayUrl,
        this.ownerDocument.location.origin,
      );
      this.modes = (['inline', 'fullscreen'] as const).filter(
        mode =>
          !payload.displayModes?.availableDisplayModes ||
          payload.displayModes.availableDisplayModes.includes(mode),
      );
      if (!this.modes.length) throw new Error('No supported MCP App display mode');
      this.mode = this.modes.includes('inline') ? 'inline' : 'fullscreen';
      this.expanded = this.mode === 'fullscreen' && !this.fillContainer;
      const nativeContext = mcpAppRecord(payload.hostContext);
      const readOnly = payload.messageSupported !== true;
      const buildContext = () => ({
        ...nativeContext,
        ...this.hostContext(frame),
        'openai/modelContext': this.selection,
        [MCP_APP_SHARED_HEADER]: this.headerLayout(frame),
        [MCP_APP_VIEW_READ_ONLY]: readOnly,
      });
      this.selection =
        (mcpAppRecord(nativeContext?.['openai/modelContext']) as McpAppModelContext | null) ?? null;
      if (this.selection && payload.updateModelContextSupported)
        context.apps.reportContext(preview.viewId, preview.title, this.selection);
      this.inactive = readOnly;
      this.mountKey++;
      this.requestUpdate();
      await this.updateComplete;
      const sourceServer = readNativeMcpAppIdentity(preview)?.serverName;
      const gatewayUrl = resources.session.gatewayUrl;
      const openedFile = !readOnly && !recovered ? context.apps.openedFile(preview) : undefined;
      let deliveredBytes = 0;
      const managedFileAvailable = context.openFile && sourceServer && payload.messageSupported &&
        await window.electron?.mcpApps?.canOpenManagedFile?.({ gatewayUrl, serverName: sourceServer })
          .then(result => result.success && result.value).catch(() => false);
      if (!current()) return;
      // A message surface or workspace tab can mount before it becomes visible.
      // The plugin can start making requests as soon as its HTML is initialized.
      await this.waitForPresentation(resources);
      if (!current()) return;
      const mount = this.renderRoot.querySelector('.mount');
      if (!mount) throw new Error('Missing MCP App mount');
      const frame = this.ownerDocument.createElement('iframe');
      frame.title = preview.title;
      frame.sandbox.add('allow-scripts', 'allow-same-origin', 'allow-forms');
      frame.style.height = '600px';
      frame.src = url;
      const owner = this.ownerDocument.defaultView!;
      let readyListener: ((event: MessageEvent) => void) | undefined;
      const proxyReady = new Promise<void>(resolve => {
        readyListener = event => {
          if (
            event.source === frame.contentWindow &&
            event.origin === new URL(url).origin &&
            event.data?.method === 'ui/notifications/sandbox-proxy-ready' &&
            event.data?.params?.sandboxUrl === url
          )
            resolve();
        };
        owner.addEventListener('message', readyListener);
      });
      mount.append(frame);
      resources.frame = frame;
      if (this.mode === 'fullscreen' && this.fillContainer) await this.setMode('fullscreen');
      const canUseView = () => current() && this.presentationIsVisible() && !resources.preparingContext;
      const canUseInteractiveView = () => canUseView() && this.context?.canDraft() === true;
      const host = createMcpAppBridge({
        session: resources.session,
        payload,
        hostContext: buildContext,
        canInteract: () => canUseInteractiveView() && !this.inactive,
        canReadHistory: canUseView,
        canTeardown: canUseInteractiveView,
        canPrepareContext: () =>
          current() && this.context?.canDraft() === true && !this.inactive,
        confirmDraft: (content, target, signal) => this.draft(content, target, signal),
        confirmFile: (path, signal) => this.confirm(path, 'file', signal),
        openFile: file => this.context?.openFile?.(file) ?? Promise.resolve(false),
        ...(openedFile ? {
          openedFile: {
            name: openedFile.name,
            byteLength: openedFile.byteLength,
            // A file selected by the user can finish loading if another tab
            // gains focus in the same session. Its exact source must stay current.
            isCurrent: () => current() && !this.inactive &&
              this.context?.canDraft() === true && this.context.apps.openedFile(preview) === openedFile,
            read: async (offset, length, signal) => {
              const bytes = await openedFile.read(offset, length, signal);
              if (current() && !signal.aborted && offset === deliveredBytes && bytes.byteLength === length)
                deliveredBytes += length;
              return bytes;
            },
          },
        } : {}),
        ...(managedFileAvailable && sourceServer ? {
          openManagedFile: async (relativePath, isCurrent, signal) => {
            const result = await window.electron.mcpApps.resolveManagedFile({
              gatewayUrl, serverName: sourceServer, relativePath,
            });
            if (!result.success) return false;
            const file = result.value;
            let taken = false;
            try {
              if (!isCurrent()) return false;
              return await this.context?.openFile?.({
                path: file.filePath, name: file.name,
                managed: { ...file, takeWorkspace: () => { taken = true; } },
                isCurrent, signal,
              }) ?? false;
            } finally {
              if (!taken) await window.electron.mcpApps.releaseWorkspace(file.requestId)
                .catch(() => undefined);
            }
          },
        } : {}),
        ...(context.openFile ? {
          previewResource: async (input, isCurrent) => {
            const staged = await window.electron.mcpApps.stageResourcePreview(input);
            if (!staged.success) return false;
            const preview = staged.value;
            let adopted = false;
            try {
              if (isCurrent()) {
                adopted = (await this.context?.openFile?.({
                  path: preview.filePath, name: input.name, preview, isCurrent,
                })) ?? false;
              }
              return adopted;
            } finally {
              if (!adopted) {
                await window.electron.mcpApps.releaseResourcePreview(staged.value.resourcePreview.id)
                  .catch(() => undefined);
              }
            }
          },
        } : {}),
        contextChanged: state => {
          this.selection = state;
        },
        close: () => {
          void this.closeApp();
        },
      });
      resources.dispose = () => {
        stopContext();
        host.dispose();
      };
      const { bridge } = host;
      const flushPresentationUpdates = () => {
        host.flushResourceUpdates();
        host.resumeHistoryDocument();
      };
      resources.flushPresentationUpdates = flushPresentationUpdates;
      if (payload.updateModelContextSupported) {
        resources.prepareContext = host.prepareContext;
        resources.refreshContext = host.refreshContext;
      }
      bridge.ondownloadfile = async ({ contents }) => {
        const localExport = resources.localExport?.connectionLost === true;
        if (localExport
          ? !this.ownsLocalExport(resources) || !this.presentationIsVisible()
          : resources.preparingContext || !current() || !this.visible() || !this.context?.canDraft())
          return { isError: true };
        try {
          const input = prepareMcpAppDownload(contents, localExport ? undefined : this.context?.getWorkingDirectory?.());
          const result = await window.electron.mcpApps.downloadFile(input);
          return result.success
            ? result.value.canceled
              ? { isError: true, _meta: { canceled: true } }
              : {}
            : { isError: true };
        } catch {
          return { isError: true };
        }
      };
      let initialized!: () => void;
      const initialization = new Promise<void>(resolve => {
        initialized = resolve;
      });
      bridge.oninitialized = () => {
        resources.sharedHeader =
          mcpAppRecord(bridge.getAppCapabilities()?.experimental?.[MCP_APP_SHARED_HEADER])
            ?.version === 1;
        initialized();
      };
      bridge.onsizechange = ({ height }) => {
        if (
          current() &&
          typeof height === 'number' &&
          Number.isFinite(height) &&
          !this.expanded &&
          !this.fillContainer
        ) {
          frame.style.height = `${Math.max(160, Math.min(1200, Math.round(height)))}px`;
        }
      };
      bridge.onrequestdisplaymode = async ({ mode }) => {
        if (
          current() &&
          this.visible() &&
          (mode === 'inline' || mode === 'fullscreen') &&
          this.modes.includes(mode)
        ) {
          await this.setMode(mode);
          bridge.setHostContext(buildContext());
        }
        return { mode: this.mode };
      };
      bridge.onopenlink = async ({ url: requested }) => {
        const link = new URL(requested);
        if (
          !current() ||
          resources.preparingContext ||
          !this.visible() ||
          !['http:', 'https:'].includes(link.protocol) ||
          link.username ||
          link.password
        )
          return { isError: true };
        const opened = await window.electron.shell.openExternal(link.href);
        return opened.success ? {} : { isError: true };
      };
      let abortListener: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new Error('MCP App initialization cancelled'));
        resources.controller.signal.addEventListener('abort', abortListener, { once: true });
      });
      let timeout = owner.setTimeout(() => resources.controller.abort(), 15_000);
      try {
        await bridge.connect(new McpAppFrameTransport(frame, new URL(url).origin));
        await Promise.race([proxyReady, aborted]);
        if (!current()) return;
        const foreground = this.waitForPresentation(resources);
        if (foreground) {
          // A hidden presentation can wait indefinitely. Only the proxy and
          // the plugin handshake have a protocol timeout.
          owner.clearTimeout(timeout);
          await foreground;
          if (!current()) return;
          timeout = owner.setTimeout(() => resources.controller.abort(), 15_000);
        }
        await bridge.sendSandboxResourceReady({ html: payload.html, csp: payload.csp });
        await Promise.race([initialization, aborted]);
      } finally {
        owner.clearTimeout(timeout);
        if (abortListener) resources.controller.signal.removeEventListener('abort', abortListener);
        if (readyListener) owner.removeEventListener('message', readyListener);
      }
      if (!current()) return;
      resources.teardown = () =>
        bridge
          .teardownResource({}, { timeout: 1500, maxTotalTimeout: 1500 })
          .then(() => undefined)
          .catch(() => undefined);
      // The presentation may have been hidden while the iframe was initializing.
      await this.waitForPresentation(resources);
      if (!current()) return;
      bridge.setHostContext(buildContext());
      await bridge.sendToolInput({ arguments: payload.toolInput ?? {} });
      if (!current()) return;
      if (payload.toolResult) await bridge.sendToolResult(payload.toolResult as never);
      if (!current()) return;
      const plugin = connectAppContent({
        payload,
        preview,
        session: resources.session,
        context,
        bridge,
        current: () => current() && this.context?.canDraft() === true,
        operationCurrent: () =>
          this.isConnected &&
          this.resources === resources &&
          this.version === version &&
          !this.closed &&
          !resources.controller.signal.aborted &&
          resources.session.isRetainedEditorCurrent(),
        priority: () => (this.visible() ? (this.fillContainer ? 2 : 1) : 0),
      });
      resources.content = plugin?.content;
      resources.ownsReadOnlyNotice = plugin?.ownsReadOnlyNotice;
      resources.contentTitle = plugin?.title;
      resources.retainOnNavigation = plugin?.retainOnNavigation;
      resources.update = () => {
        bridge.setHostContext(buildContext());
        flushPresentationUpdates();
      };
      const doc = frame.ownerDocument;
      doc.addEventListener('visibilitychange', flushPresentationUpdates);
      const stopVisibility = this.observeDirectVisibility(flushPresentationUpdates);
      const observer = new (owner as Window & typeof globalThis).MutationObserver(() =>
        resources.update?.(),
      );
      observer.observe(this.ownerDocument.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'style', 'lang'],
      });
      const Resize = (owner as Window & typeof globalThis).ResizeObserver;
      const resize = new Resize(() => resources.update?.());
      resize.observe(this);
      resources.stopAuthenticatedContent = () => {
        resources.stopAuthenticatedContent = undefined;
        plugin?.dispose();
      };
      resources.dispose = () => {
        stopContext();
        resources.stopAuthenticatedContent?.();
        observer.disconnect();
        resize.disconnect();
        stopVisibility?.();
        doc.removeEventListener('visibilitychange', flushPresentationUpdates);
        host.dispose();
      };
      if (payload.updateModelContextSupported) void host.refreshContext().catch(() => undefined);
      if (!current()) return;
      if (!recovered && !readOnly && context.isLocalExportOwner &&
        resources.session.contentAdapter?.adapter.localExportOnDisconnect) {
        resources.localExport = {
          preview,
          owner: context.isLocalExportOwner,
          ready: () => !openedFile || deliveredBytes === openedFile.byteLength,
          connectionLost: false,
        };
      }
      resources.session.preservePresentation =
        this.shouldPreservePresentation();
      this.loading = false;
    } catch (error) {
      if (this.resources === resources) {
        this.clear();
        this.viewRecoveryUnavailable = error instanceof McpAppViewRecoveryUnavailable;
        this.error = i18nService.t('mcpAppsUnavailable');
      }
    }
  }

  resume(presentationContext?: McpAppViewContext, preserveOnly = false): void {
    if (this.closed || this.resources?.localExport?.connectionLost || this.context?.isCurrent()) return;
    const context = presentationContext ?? this.context?.resume?.();
    if (!context?.isCurrent()) return;
    if (
      preserveOnly &&
      (!this.resources?.session.suspended ||
        !this.resources.session.sameNativeIdentity(context.apps.bind()))
    )
      return;
    if (
      presentationContext &&
      this.resources &&
      (this.resources.apps !== context.apps ||
        !this.resources.session.sameNativeIdentity(context.apps.bind()))
    )
      return;
    if (this.resources?.session.suspended && context.apps.resume(this.resources.session)) {
      this.context = context;
      this.error = '';
      this.resources.update?.();
      void this.resources.refreshContext?.().catch(() => undefined);
      this.requestUpdate();
      return;
    }
    this.clear();
    this.context = context;
    this.lastSession = undefined;
    this.error = '';
    this.requestUpdate();
  }

  get workspaceContext(): McpAppViewContext | undefined {
    if (
      this.isConnected && !this.loading && !this.error && !this.closed &&
      this.resources?.session.isCurrent() && this.context?.isCurrent()
    ) return this.context;
    return undefined;
  }

  get hasLocalExport(): boolean {
    const resources = this.resources;
    return resources?.localExport?.connectionLost === true && this.ownsLocalExport(resources);
  }

  async prepareContext(signal?: AbortSignal): Promise<void> {
    const resources = this.resources;
    if (!this.workspaceContext || !resources?.prepareContext || this.inactive ||
      resources.preparingContext || signal?.aborted) return;
    resources.preparingContext = true;
    try {
      const frame = resources.controller.signal;
      await resources.prepareContext(signal ? AbortSignal.any([signal, frame]) : frame);
    } finally {
      resources.preparingContext = false;
      resources.flushPresentationUpdates?.();
    }
  }

  closeApp(): Promise<void> {
    if (this.closing) return this.closing;
    const resources = this.resources;
    this.retryFocusContext = undefined;
    this.contextCleanupUnconfirmed = false;
    this.cancelReopen();
    this.closed = true;
    this.confirmation?.respond(false);
    this.confirmation = undefined;
    this.expanded = false;
    this.mode = 'inline';
    this.error = '';
    this.closing = (async () => {
      try {
        await resources?.teardown?.();
        resources?.dispose?.();
        if (resources) resources.dispose = undefined;
        await this.lastSession?.close();
      } catch {
        this.contextCleanupUnconfirmed = true;
        this.error = i18nService.t('mcpAppsCloseUnknown');
      } finally {
        this.clear();
        this.requestUpdate();
        this.expansionFocus?.focus();
        this.expansionFocus = undefined;
      }
    })();
    return this.closing;
  }

  private async setMode(mode: 'inline' | 'fullscreen'): Promise<void> {
    const localReturn = mode === 'inline' && this.resources?.localExport?.connectionLost &&
      this.ownsLocalExport(this.resources) && this.presentationIsVisible();
    if (this.closed || (!this.visible() && !localReturn) || !this.modes.includes(mode)) return;
    if (this.fillContainer) {
      let accepted = false;
      this.dispatchEvent(
        new CustomEvent(McpAppEvent.DisplayMode, {
          bubbles: true,
          composed: true,
          detail: {
            mode,
            respond: (value: boolean) => {
              accepted = value;
            },
          },
        }),
      );
      if (!accepted) return;
    }
    if (mode === 'fullscreen' && this.mode !== 'fullscreen')
      this.expansionFocus = this.shadowRoot?.activeElement as HTMLElement | undefined;
    this.mode = mode;
    this.expanded = mode === 'fullscreen' && !this.fillContainer;
    await this.updateComplete;
    if (mode === 'inline') {
      const focus = this.expansionFocus?.isConnected
        ? this.expansionFocus
        : this.renderRoot.querySelector<HTMLButtonElement>('[data-action="display-mode"]');
      focus?.focus();
      this.expansionFocus = undefined;
    }
    this.resources?.update?.();
  }

  cancelReopen(): void {
    const pending = this.reopening;
    if (!pending) return;
    this.reopening = undefined;
    pending.abort();
    this.loading = false;
  }

  private get blankReopen() {
    const open = this.context?.reopenBlank;
    return !this.closed && open?.viewId === this.preview?.viewId ? open : undefined;
  }

  private async reload(openBlank = false): Promise<void> {
    const blank = openBlank ? this.blankReopen : undefined;
    if (this.loading || (openBlank && (!this.viewRecoveryUnavailable || blank?.status() !== 'ready')))
      return;
    const context = this.context;
    const preview = this.preview;
    const opening = new AbortController();
    const current = () => this.isConnected && this.context === context && this.preview === preview;
    this.reopening = opening;
    this.loading = true;
    try {
      await this.closing;
      if (!current() || opening.signal.aborted) return;
      const version = this.version;
      const opened = await blank?.open(opening.signal);
      if (!current() || this.version !== version || opening.signal.aborted) return;
      if (opened?.status === 'unknown') {
        this.error = i18nService.t('mcpAppsOperationUnknown');
        return;
      }
      const reopened = opened ?? (context?.reopen ? await context.reopen(opening.signal) : undefined);
      let refreshed = reopened?.context ?? context;
      if (!reopened && context?.refresh && (!context.isCurrent() || !context.apps.ready))
        refreshed = await context.refresh();
      if (!current() || this.version !== version || opening.signal.aborted || !refreshed?.isCurrent()) return;
      if (reopened && !isNativeMcpAppPreview(reopened.preview)) return;
      this.context = refreshed;
      this.clear();
      if (reopened) this.preview = reopened.preview;
      this.closed = false;
      this.closing = undefined;
      this.lastSession = undefined;
      this.error = '';
      this.requestUpdate();
    } catch {
      if (current() && !opening.signal.aborted) this.error = i18nService.t('mcpAppsUnavailable');
    } finally {
      if (this.reopening === opening) {
        this.reopening = undefined;
        this.loading = false;
      }
      if (blank && this.isConnected && this.preview === preview) this.requestUpdate();
    }
  }

  get contentIdentity(): Readonly<McpAppContentIdentity> | undefined {
    return this.resources?.content;
  }

  get contentTitle(): string | undefined {
    return this.resources?.contentTitle;
  }

  /** A native canvas may still serve its originating run after its row disappears. */
  get retainOnNavigation(): boolean {
    return Boolean(
      !this.closed && this.resources?.retainOnNavigation && this.context?.resume &&
      this.resources.session.hasPendingPreparedRun,
    );
  }

  get retainOnWorkspaceCleanup(): boolean {
    return !this.closed && (this.resources?.preparingContext === true || this.retainOnNavigation);
  }

  private shouldPreservePresentation(): boolean {
    return (
      (this.fillContainer || this.retainPresentation || this.retainOnNavigation) &&
      Boolean(this.context?.resume)
    );
  }

  get canReference(): boolean {
    return Boolean(
      !this.closed &&
      !this.loading &&
      !this.error &&
      this.resources?.frame &&
      this.resources.session.isCurrent() &&
      this.context?.isCurrent(),
    );
  }

  get showReadOnlyNotice(): boolean {
    return this.inactive && !this.closed && !this.resources?.ownsReadOnlyNotice;
  }

  /** Pin and navigation can occur before Lit's next update. Fence synchronously. */
  setPresentationRetention(retain: boolean): void {
    this.retainPresentation = retain;
    if (this.resources && !this.loading && this.resources.session.isCurrent())
      this.resources.session.preservePresentation =
        this.shouldPreservePresentation();
  }

  returnToMessage(): void {
    this.fillContainer = false;
    if (this.modes.includes('inline')) this.mode = 'inline';
    this.expanded = this.mode === 'fullscreen';
    this.requestUpdate();
    void this.updateComplete.then(() => this.resources?.update?.());
  }

  protected render() {
    const t = (key: string) => i18nService.t(key);
    const confirmation = this.confirmation;
    const blankReopenStatus = this.blankReopen?.status();
    const identity = readNativeMcpAppIdentity(this.preview);
    const icons = identity
      ? resolveMcpAppIcons(this.context?.apps.iconCatalog, identity)
      : undefined;
    // Pinned message views expose the notice in their tab; standalone views use this fallback.
    const showStandaloneNotice = this.showReadOnlyNotice && this.fillContainer && !this.pinPresentation;
    const readOnlyLabel = t('mcpAppsReadOnly');
    const readOnlyIcon = html`<span class="read-only-icon" role="img" aria-label=${readOnlyLabel} title=${readOnlyLabel}
      >${icon('M7 10V7a5 5 0 0 1 10 0v3 M6 10h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z M12 14v2')}</span>`;
    return html`
      <header
        ?shared=${this.sharedHeader}
        ?hidden=${this.fillContainer && !this.closed}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === 'Escape' && this.expanded && this.modes.includes('inline')) {
            event.preventDefault();
            void this.setMode('inline');
          }
        }}
      >
        <span class="branding">
          <span class="app-icon" aria-hidden="true"
            >${renderMcpAppIcon(icons, this.failedIcons, src => {
              this.failedIcons = [...this.failedIcons, src];
              this.requestUpdate();
            })}</span
          >
          <span class="title" title=${this.contentTitle ?? this.preview?.title ?? t('mcpAppsTitle')}
            >${this.contentTitle ?? this.preview?.title ?? t('mcpAppsTitle')}</span
          >
        </span>
        ${this.showReadOnlyNotice && !this.fillContainer ? html`<span class="notice">${readOnlyIcon}</span>` : nothing}
        <span class="app-header-space" aria-hidden="true"></span>
        <span class="host-actions">
          ${
            !this.closed
              ? html`${this.pinPresentation ? html`<button class="icon-button" data-action="pin" ?disabled=${!this.canReference} aria-label=${t('mcpAppsPin')} title=${t('mcpAppsPin')} @click=${() => this.pinPresentation?.()}>${icon('M14 3h7v7 M21 3l-9 9 M21 14v6H4V3h6')}</button>` : nothing}${!this.expanded && this.modes.includes('inline') && this.modes.includes('fullscreen') ? html`<button class="icon-button" data-action="display-mode" aria-label=${t(this.mode === 'fullscreen' ? 'mcpAppsReturn' : 'mcpAppsExpand')} title=${t(this.mode === 'fullscreen' ? 'mcpAppsReturn' : 'mcpAppsExpand')} @click=${() => void this.setMode(this.mode === 'fullscreen' ? 'inline' : 'fullscreen')}>${icon(this.mode === 'fullscreen' ? 'M4 9h5V4 M20 9h-5V4 M4 15h5v5 M20 15h-5v5' : 'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5')}</button>` : nothing}
                  <button
                    class="icon-button"
                    data-action="dismiss"
                    aria-label=${t(this.expanded && this.modes.includes('inline') ? 'mcpAppsReturn' : 'mcpAppsClose')}
                    title=${t(this.expanded && this.modes.includes('inline') ? 'mcpAppsReturn' : 'mcpAppsClose')}
                    @click=${() => {
                      if (this.expanded && this.modes.includes('inline'))
                        void this.setMode('inline');
                      else void this.closeApp();
                    }}
                  >
                    ${icon('m6 6 12 12 M6 18 18 6')}
                  </button>`
              : html`<button
                  class="icon-button"
                  data-action="reopen"
                  aria-label=${t('mcpAppsReopen')}
                  title=${t('mcpAppsReopen')}
                  ?disabled=${this.loading}
                  @click=${() => void this.reload()}
                >
                  ${icon('M3 10a9 9 0 1 1 2.6 8.4 M3 4v6h6')}
                </button>`
          }
        </span>
      </header>
      ${
        confirmation
          ? html`<div class="confirmation">
              ${t(confirmation.purpose === 'file' ? 'mcpAppsConfirmFile' : confirmation.purpose === 'new' ? 'mcpAppsConfirmNewDraft' : 'mcpAppsConfirmDraft')}
              <p>${confirmation.text}</p>
              <div class="actions">
                <button class="primary" @click=${() => confirmation.respond(true)}>
                  ${t(confirmation.purpose === 'file' ? 'mcpAppsPreview' : 'mcpAppsAddDraft')}
                </button>
                <button @click=${() => confirmation.respond(false)}>
                  ${t('mcpAppsCancel')}
                </button>
              </div>
            </div>`
          : nothing
      }
      ${showStandaloneNotice ? html`<div class="notice">${readOnlyIcon}</div>` : nothing}
      ${this.resources?.localExport?.connectionLost ? html`<div class="notice" role="status">${t('mcpAppsLocalExport')}</div>` : nothing}
      ${this.loading ? html`<div class="status" role="status">${renderMcpAppLoading(t('mcpAppsLoading'))}</div>` : nothing}
      ${
        this.error && !this.loading
          ? html`<div class="status" role="status">
              <span>${blankReopenStatus === 'unknown' ? t('mcpAppsOperationUnknown') : this.error}</span>
              ${
                !this.closed
                  ? html`<button
                      data-action="retry"
                      @click=${(event: Event) => {
                        if (this.shadowRoot?.activeElement === event.currentTarget)
                          this.retryFocusContext = this.context;
                        void this.reload();
                      }}
                    >
                      ${t('mcpAppsRetry')}
                    </button>
                    ${this.viewRecoveryUnavailable && blankReopenStatus === 'ready' ? html`<button
                      ?disabled=${this.loading}
                      @click=${() => void this.reload(true)}
                    >${t('mcpAppsReopenBlank')}</button>` : nothing}`
                  : nothing
              }
            </div>`
          : nothing
      }
      ${this.closed && !this.resources ? nothing : keyed(this.mountKey, html`<div class="mount"></div>`)}
    `;
  }
}

if (!customElements.get('mcp-app-view')) customElements.define('mcp-app-view', McpAppView);

/** Optional content association cannot replace current native view authorization. */
export function findMcpAppContentView(
  reference: McpAppContentReference,
  context: McpAppViewContext,
): McpAppView | undefined {
  const source = reference.content;
  if (
    !isNativeAppReference(reference) ||
    !context.isCurrent() ||
    context.sessionKey !== source.sessionKey
  )
    return;
  const binding = context.apps.bind();
  if (binding.sessionId !== source.sessionId || binding.agentId !== source.agentId) return;
  return [...appViews].find(view => {
    if (!view.context?.isCurrent()) return false;
    const owner = view.context.apps.bind();
    if (
      owner.sessionKey !== source.sessionKey ||
      owner.sessionId !== source.sessionId ||
      owner.agentId !== source.agentId
    )
      return false;
    if (view.contentIdentity)
      return (Object.keys(source) as Array<keyof McpAppContentIdentity>).every(
        key => view.contentIdentity?.[key] === source[key],
      );
    const identity = readNativeMcpAppIdentity(view.preview);
    return (
      identity?.viewId === source.originViewId &&
      identity.serverName === source.serverName &&
      identity.uiResourceUri === source.uiResourceUri &&
      identity.originSessionKey === source.sessionKey
    );
  });
}
