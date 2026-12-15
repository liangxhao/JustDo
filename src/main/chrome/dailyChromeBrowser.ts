import { randomUUID } from 'node:crypto';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { type CallToolResult, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

import { chromeAddress, chromeTitle } from '../../../plugins/chrome-extensions/browser-control/contract.js';
import type { DeviceJob } from '../../shared/protocol.js';

export const chromeDevToolsPackageEntry = 'chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js';

type BrowserImage = { mimeType: 'image/png' | 'image/jpeg'; data: string };

class DailyChromeError extends Error {
  constructor(message: string, readonly code = 'BROWSER_NOT_DISPATCHED') {
    super(message);
  }
}

const connectionUnavailable = (message: string) => new DailyChromeError(message, 'BROWSER_CHROME_UNAVAILABLE');
const unknown = () => new DailyChromeError(
  'Chrome may have applied the action. Check the target page before repeating it.', 'TOOL_OUTCOME_UNKNOWN');
const ownRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

interface DailyChromeBrowserDependencies {
  resolveRuntime: () => Promise<{ nodePath: string; entryPath: string }>;
}

interface ChromeRun {
  abort: AbortController;
  client?: Promise<Client>;
  targets: Map<string, number>;
  queue: Promise<unknown>;
  connected: boolean;
}

interface ChromePage {
  id: number;
  url: string;
  title: string;
}

interface ChromeApprovalTarget {
  targetId: string;
  page: ChromePage;
  documentRequest?: number;
}

const MCP_TIMEOUT_MS = 45_000;
// The Host's device exchange times out after 30 seconds. Stop queued CDP
// dispatch before the turn can continue on an unconfirmed result.
const DEVICE_TIMEOUT_MS = 27_000;
const NAVIGATION_TIMEOUT_MS = 25_000;
const SNAPSHOT_MAX_CHARS = 50_000;
const DEFAULT_WAIT_MS = 10_000;
const MAX_WAIT_MS = 25_000;
const SCREENSHOT_MAX_BASE64_LENGTH = Math.ceil((5 * 1024 * 1024) / 3) * 4;

const createRun = (): ChromeRun => ({
  abort: new AbortController(),
  targets: new Map(),
  queue: Promise.resolve(),
  connected: false,
});

const chromePage = (value: unknown): value is ChromePage => {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<ChromePage>;
  return Number.isSafeInteger(page.id) && typeof page.url === 'string' && typeof page.title === 'string';
};

const readPages = (result: CallToolResult): ChromePage[] => {
  const pages = result.structuredContent?.pages;
  return Array.isArray(pages) ? pages.filter(chromePage) : [];
};

const readText = (result: CallToolResult): string =>
  result.content.flatMap(entry => entry.type === 'text' ? [entry.text] : []).join('\n');

const redactSnapshotUrls = (text: string, format?: (address: string) => string): string =>
  text.replace(/https?:\/\/[^\s"'<>]+/giu, value => {
    const address = chromeAddress(value);
    if (!address) return '[redacted URL]';
    return format ? format(address) : address;
  });

function filterSnapshot(root: unknown, tokens: string[], maximum: number) {
  if (!ownRecord(root)) throw new DailyChromeError('Chrome did not return an accessibility snapshot.');
  const pending: unknown[] = [root];
  const lines: string[] = [];
  let remaining = maximum;
  while (pending.length) {
    const node = pending.pop();
    if (!ownRecord(node)) continue;
    const { id, role, children } = node;
    const name = typeof node.name === 'string' ? redactSnapshotUrls(node.name) : '';
    // Chromium can include entered text in the accessible children of inputs.
    if (Array.isArray(children) && !/^(?:textbox|searchbox|combobox|spinbutton)$/i.test(String(role))) {
      for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
    }
    if (typeof id !== 'string') continue;
    const label = name.toLowerCase();
    if (!tokens.every(token => label.includes(token))) continue;
    const url = chromeAddress(node.url);
    const line = `uid=${id} ${typeof role === 'string' ? `${role} ` : ''}${JSON.stringify(name)}${url ? ` url=${JSON.stringify(url)}` : ''}`;
    if (line.length + Number(lines.length > 0) > remaining) return { text: lines.join('\n'), truncated: true };
    remaining -= line.length + Number(lines.length > 0);
    lines.push(line);
  }
  return { text: lines.join('\n'), truncated: false };
}

const readUrl = (command: Record<string, unknown>): string => {
  const value = command.url ?? command.targetUrl;
  const url = chromeAddress(typeof value === 'string' ? value.trim() : value);
  if (!url) throw new DailyChromeError('Daily Chrome requires an HTTP(S) URL without credentials or sensitive query parameters.');
  return url;
};

const readWebPage = (pages: ChromePage[], pageId: number): ChromePage => {
  const page = pages.find(item => item.id === pageId);
  if (!page || !chromeAddress(page.url)) {
    throw new DailyChromeError('This task’s Chrome page is closed or has left its supported web page.', 'BROWSER_TARGET_UNAVAILABLE');
  }
  return page;
};

const describePage = (page: ChromePage, targetId: string) => ({
  targetId,
  url: chromeAddress(page.url),
  title: chromeTitle(page.title, page.url),
});

function approvalAddress(address: string) {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
}

const changedTarget = () => new DailyChromeError(
  'The approved Chrome task page changed. Review a new approval for the current page.', 'BROWSER_TARGET_UNAVAILABLE');

const requiredString = (value: unknown, name: string, allowEmpty = false): string => {
  if (typeof value !== 'string' || value.length > 2000 || (!allowEmpty && !value.trim())) {
    throw new DailyChromeError(`Daily Chrome requires ${name}.`);
  }
  return value;
};

function snapshotRef(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,12}_\d{1,12}$/.test(value))
    throw new DailyChromeError('Daily Chrome requires a current snapshot reference.');
  return value;
}

const isDefaultInputOption = (key: string, value: unknown): boolean =>
  (key === 'button' && value === 'left') ||
  (key === 'modifiers' && Array.isArray(value) && value.length === 0) ||
  ((key === 'slowly' || key === 'submit') && value === false) ||
  (key === 'delayMs' && value === 0);

const actCall = (request: Record<string, unknown>) => {
  const withKind = (name: string, args: Record<string, unknown>, supported: string[]) => {
    const acceptedKeys = ['kind', 'browser', 'targetId', ...supported];
    if (Object.entries(request).some(([key, value]) => value !== undefined &&
      !acceptedKeys.includes(key) && !isDefaultInputOption(key, value),
    )) throw new DailyChromeError('This daily Chrome action does not support the requested input options.');
    return { name, args };
  };
  switch (request.kind) {
    case 'click':
      return withKind('click', {
        uid: snapshotRef(request.ref),
        ...(request.doubleClick === true ? { dblClick: true } : {}),
      }, ['ref', 'doubleClick']);
    case 'type':
      return withKind('fill', {
        uid: snapshotRef(request.ref),
        value: requiredString(request.text, 'input text', true),
      }, ['ref', 'text']);
    case 'press':
      return withKind('press_key', {
        key: requiredString(request.key, 'a key'),
      }, ['key']);
    case 'hover':
      return withKind('hover', { uid: snapshotRef(request.ref) }, ['ref']);
    case 'drag':
      return withKind('drag', {
        from_uid: snapshotRef(request.startRef),
        to_uid: snapshotRef(request.endRef),
      }, ['startRef', 'endRef']);
    case 'wait': {
      const timeout = typeof request.timeoutMs === 'number' && Number.isSafeInteger(request.timeoutMs)
        ? Math.min(Math.max(1, request.timeoutMs), MAX_WAIT_MS)
        : DEFAULT_WAIT_MS;
      return withKind('wait_for', {
        text: [requiredString(request.text, 'visible text to wait for')], timeout, visible: true,
      }, ['text', 'timeoutMs']);
    }
    default:
      throw new DailyChromeError('Daily Chrome supports click, type, press, hover, drag, and waiting for visible text.');
  }
};

function outcome(opened: unknown, navigated: unknown) {
  const openedTabs = Array.isArray(opened) ? opened.flatMap(tab => {
    if (!ownRecord(tab)) return [];
    const url = chromeAddress(tab.url);
    return url ? [{ url, title: chromeTitle(tab.title, url) }] : [];
  }) : [];
  const navigatedToUrl = chromeAddress(navigated);
  return {
    ...(openedTabs.length ? { openedTabs } : {}),
    ...(navigatedToUrl ? { navigatedToUrl } : {}),
  };
}

type DailyResult = string | { text: string; image: BrowserImage };

interface DailyCommand {
  action: 'tabs' | 'open' | 'navigate' | 'snapshot' | 'text' | 'screenshot' | 'act';
  targetId?: string;
  url?: string;
  query?: string;
  maxChars?: number;
  format?: 'png' | 'jpeg';
  act?: ReturnType<typeof actCall>;
}

function commandFrom(input: unknown): DailyCommand {
  if (!ownRecord(input)) throw new DailyChromeError('Expected a Chrome tool request.');
  const { action, targetId } = input;
  const target = typeof targetId === 'string' ? targetId : undefined;
  const hasRegion = input.selector !== undefined || input.frame !== undefined;
  switch (action) {
    case 'tabs':
      return { action };
    case 'open':
    case 'navigate':
      return { action, targetId: target, url: readUrl(input) };
    case 'text':
    case 'snapshot':
      if (hasRegion) throw new DailyChromeError('Daily Chrome observations use the task page accessibility tree without a selector or frame.');
      return { action, targetId: target, query: typeof input.query === 'string' ? input.query.slice(0, 2000) : undefined,
        maxChars: typeof input.maxChars === 'number' && Number.isSafeInteger(input.maxChars) ? input.maxChars : undefined };
    case 'screenshot':
      if (hasRegion || input.fullPage === true || input.labels === true || input.ref !== undefined || input.element !== undefined)
        throw new DailyChromeError('Daily Chrome captures the task tab viewport without cropping or labels.');
      return { action, targetId: target, format: input.type === 'png' ? 'png' : 'jpeg' };
    default: {
      const raw = action === 'act' ? input.request : input;
      if (!ownRecord(raw)) throw new DailyChromeError('Daily Chrome actions require a nested request.');
      const { action: verb, kind = verb, ...request } = raw;
      const scoped = typeof request.targetId === 'string' ? request.targetId : target;
      const act = kind === 'scroll' && (request.direction === 'up' || request.direction === 'down')
        ? actCall({ kind: 'press', key: request.direction === 'up' ? 'PageUp' : 'PageDown' })
        : actCall({ ...request, kind: kind === 'fill' && typeof request.ref === 'string' ? 'type' : kind });
      return { action: 'act', targetId: scoped, act };
    }
  }
}

interface DailyProposal { runId: string; command: DailyCommand; target?: ChromeApprovalTarget }

function describeCommand(command: DailyCommand, zh: boolean): string {
  switch (command.action) {
    case 'open': return (zh ? '新建 Chrome 任务标签页\n' : 'Open a new Chrome task tab\n') + command.url;
    case 'navigate': return (zh ? '在此 Chrome 任务标签页中访问\n' : 'Navigate this Chrome task tab to\n') + command.url;
    case 'tabs': return zh ? '列出本轮创建的 Chrome 任务标签页。' : 'List the Chrome task tabs opened in this turn.';
    case 'screenshot': return zh ? '截取 Chrome 任务标签页的可见内容并发送给模型。' : 'Capture the visible task tab and send the image to the model.';
    case 'act': return (zh ? '在此 Chrome 任务标签页中执行\n' : 'Run in this Chrome task tab\n') + JSON.stringify(command.act);
    default: return zh ? '将 Chrome 任务标签页的无障碍快照发送给模型。' : 'Share the Chrome task tab’s accessibility snapshot with the model.';
  }
}

/** Main authorizes the exact turn and request before the CDP connection makes any changes. */
class DailyChromeBrowser {
  private readonly runs = new Map<string, ChromeRun>();
  private readonly proposals = new Map<string, DailyProposal>();
  private readonly lifetime = new AbortController();

  constructor(private readonly deps: DailyChromeBrowserDependencies) {}

  state() {
    return { connected: [...this.runs.values()].some(run => run.connected) };
  }

  async test(): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    const run = createRun();
    try {
      await this.call(run, AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(MCP_TIMEOUT_MS)]), 'list_pages');
    } finally {
      await this.close(run);
    }
  }

  async prepare(input: unknown, zh: boolean, job: DeviceJob) {
    this.lifetime.signal.throwIfAborted();
    const command = commandFrom(input);
    let target: ChromeApprovalTarget | undefined;
    if (command.action !== 'tabs' && command.action !== 'open') {
      const run = this.runs.get(job.runId);
      const targetId = command.targetId ?? (run?.targets.size === 1 ? run.targets.keys().next().value : undefined);
      const pageId = targetId && run?.targets.get(targetId);
      if (!run || !targetId || typeof pageId !== 'number') {
        throw new DailyChromeError(targetId || !run?.targets.size
          ? 'Open a tab for this task in Chrome before trying to control it.'
          : 'Daily Chrome requires the tab ID returned by open.', 'BROWSER_TARGET_UNAVAILABLE');
      }
      const signal = this.operationSignal(run);
      target = await this.readTarget(run, signal, targetId, pageId);
      signal.throwIfAborted();
    }
    const id = randomUUID();
    this.proposals.set(id, { command, runId: job.runId, target });
    const content = describeCommand(command, zh);
    if (!target) return { id, path: 'Chrome · CDP', content };
    const path = approvalAddress(target.page.url);
    return { id, path, content: `${chromeTitle(redactSnapshotUrls(target.page.title, approvalAddress), path)}\n${content}` };
  }

  async execute(ticket: string): Promise<DailyResult> {
    const proposal = this.proposals.get(ticket);
    this.proposals.delete(ticket);
    if (!proposal) throw new DailyChromeError('This Chrome approval expired before dispatch.');
    const { runId, command, target } = proposal;
    const existing = this.runs.get(runId);
    if (!existing && command.action === 'tabs') return JSON.stringify({ ok: true, tabs: [], tabCount: 0 });
    const run = existing ?? createRun();
    this.runs.set(runId, run);
    const signal = this.operationSignal(run);
    const operation = run.queue.then(() => this.runCommand(run, signal, command, target));
    run.queue = operation.catch((): void => {});
    const result = await operation;
    if (result.image) {
      const { image, ...details } = result;
      return { text: JSON.stringify(details), image };
    }
    return JSON.stringify(result);
  }

  cancel(ticket: string): void { this.proposals.delete(ticket); }

  finishRun(runId: string): void {
    for (const [id, proposal] of this.proposals) {
      if (proposal.runId === runId) this.proposals.delete(id);
    }
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.delete(runId);
    void this.close(run);
  }

  invalidate(): void {
    this.proposals.clear();
    for (const runId of this.runs.keys()) this.finishRun(runId);
  }

  async dispose(): Promise<void> {
    this.lifetime.abort();
    this.proposals.clear();
    const runs = [...this.runs.values()];
    this.runs.clear();
    await Promise.all(runs.map(run => this.close(run)));
  }

  private async close(run: ChromeRun): Promise<void> {
    run.abort.abort();
    const client = await run.client?.catch(() => undefined);
    await client?.close().catch(() => undefined);
  }

  private operationSignal(run: ChromeRun): AbortSignal {
    return AbortSignal.any([run.abort.signal, this.lifetime.signal, AbortSignal.timeout(DEVICE_TIMEOUT_MS)]);
  }

  private async connect(signal: AbortSignal): Promise<Client> {
    let client: Client | undefined;
    try {
      const { nodePath, entryPath } = await this.deps.resolveRuntime();
      signal.throwIfAborted();
      const transport = new StdioClientTransport({
        command: nodePath,
        args: [
          entryPath, '--autoConnect', '--page-id-routing', '--experimentalStructuredContent',
          '--no-usage-statistics', '--no-performance-crux', '--no-javascript-evaluation',
          '--no-file-navigations', '--no-source-maps', '--screenshot-max-width=1440', '--screenshot-max-height=1080',
        ],
        env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY: '1' },
        stderr: 'ignore',
      });
      client = new Client({ name: 'daily-chrome-browser', version: '1.0.0' });
      await client.connect(transport, { signal, timeout: MCP_TIMEOUT_MS });
      return client;
    } catch {
      await client?.close().catch(() => undefined);
      throw connectionUnavailable('The bundled Chrome connection could not start.');
    }
  }

  private async call(
    run: ChromeRun,
    signal: AbortSignal,
    name: string,
    args: Record<string, unknown> = {},
    mutating = false,
  ): Promise<CallToolResult> {
    if (signal.aborted) throw new DailyChromeError('This Chrome operation expired before dispatch.');
    const pendingConnection = run.client ??= this.connect(signal);
    const client = await pendingConnection.catch((error: unknown) => {
      if (run.client === pendingConnection) run.client = undefined;
      throw error;
    });
    if (signal.aborted) throw new DailyChromeError('This Chrome operation expired before dispatch.');
    let result: CallToolResult;
    try {
      // The SDK's return type also includes the legacy result schema, but this
      // request explicitly selects the current schema.
      result = await client.callTool({ name, arguments: args }, CallToolResultSchema, {
        signal, timeout: MCP_TIMEOUT_MS,
      }) as CallToolResult;
    } catch {
      run.connected = false;
      if (mutating) throw unknown();
      if (name === 'wait_for')
        throw new DailyChromeError('Chrome could not confirm the wait condition before the connection ended.');
      throw connectionUnavailable('Chrome lost the connection or timed out.');
    }
    if (signal.aborted) {
      if (mutating) throw unknown();
      throw new DailyChromeError('This Chrome operation expired.');
    }
    if (result.structuredContent?.reconnected === true) {
      run.targets.clear();
      if (mutating) throw unknown();
      if (name !== 'list_pages') throw new DailyChromeError('Chrome reconnected. Open a new task tab before continuing.');
    }
    if (result.isError) {
      const error = readText(result);
      if (/connect to chrome|DevToolsActivePort|remote debugging|permission.*(denied|notification)/iu.test(error)) {
        run.connected = false;
        throw connectionUnavailable('Open Chrome, enable remote debugging in chrome://inspect/#remote-debugging, and approve Chrome’s connection prompt.');
      }
      if (name === 'wait_for')
        throw new DailyChromeError('Chrome did not confirm that the requested text became visible.');
      if (mutating) throw unknown();
      throw new DailyChromeError('Chrome could not complete the request. Check the task tab and refresh its snapshot.');
    }
    run.connected = true;
    return result;
  }

  private async navigate(run: ChromeRun, signal: AbortSignal, pageId: number, url: string) {
    const result = await this.call(run, signal, 'navigate_page', {
      pageId, type: 'url', url, timeout: NAVIGATION_TIMEOUT_MS,
    }, true);
    // The pinned MCP reports some navigation failures in a successful RPC result.
    if (!readText(result).startsWith('Successfully navigated to ')) throw unknown();
    const page = readPages(result).find(item => item.id === pageId);
    if (!page || !chromeAddress(page.url)) throw unknown();
    return page;
  }

  private async readTarget(
    run: ChromeRun, signal: AbortSignal, targetId: string, pageId: number, approvedUrl?: string,
  ): Promise<ChromeApprovalTarget> {
    if (run.targets.get(targetId) !== pageId) throw changedTarget();
    const pages = readPages(await this.call(run, signal, 'list_pages'));
    if (run.targets.get(targetId) !== pageId) throw changedTarget();
    const page = readWebPage(pages, pageId);
    if (approvedUrl !== undefined && page.url !== approvedUrl) throw changedTarget();
    // DevTools' page inventory has no document ID. A recorded top-level
    // document request also detects ordinary reloads at the same address.
    const result = await this.call(run, signal, 'list_network_requests', {
      pageId, pageSize: 1, resourceTypes: ['document'],
    });
    const requests = result.structuredContent?.networkRequests;
    const first = Array.isArray(requests) ? requests[0] : undefined;
    const address = new URL(page.url);
    address.hash = '';
    const documentRequest = ownRecord(first) && first.url === address.href &&
      typeof first.requestId === 'number' && Number.isSafeInteger(first.requestId) ? first.requestId : undefined;
    return { targetId, page, documentRequest };
  }

  private async confirmTarget(run: ChromeRun, signal: AbortSignal, target: ChromeApprovalTarget) {
    const { targetId, page, documentRequest } = target;
    const current = await this.readTarget(run, signal, targetId, page.id, page.url);
    if (current.documentRequest !== documentRequest) throw changedTarget();
    return current.page;
  }

  private async runCommand(
    run: ChromeRun,
    signal: AbortSignal,
    command: DailyCommand,
    target?: ChromeApprovalTarget,
  ): Promise<Record<string, unknown> & { image?: BrowserImage }> {
    if (command.action === 'tabs') {
      if (run.targets.size === 0) return { ok: true, tabs: [], tabCount: 0 };
      const pages = readPages(await this.call(run, signal, 'list_pages'));
      const tabs = Array.from(run.targets).flatMap(([targetId, id]) => {
        const page = pages.find(item => item.id === id);
        return page && chromeAddress(page.url)
          ? [{ ...describePage(page, targetId), suggestedTargetId: targetId, type: 'page' }]
          : [];
      });
      return { ok: true, tabs, tabCount: tabs.length };
    }
    if (command.action === 'open' && command.url) {
      // The MCP reports the page inventory, not the created ID. Only our fresh marker
      // identifies the new page if the user's other tabs change during creation.
      const marker = `about:blank#${randomUUID()}`;
      const result = await this.call(run, signal, 'new_page', { url: marker, timeout: NAVIGATION_TIMEOUT_MS }, true);
      const page = readPages(result).find(item => item.url === marker);
      if (!page) throw unknown();
      // A task tab already exists even if Chrome cannot confirm its navigation.
      const loaded = await this.navigate(run, signal, page.id, command.url).catch(() => { throw unknown(); });
      const targetId = randomUUID();
      run.targets.set(targetId, page.id);
      return { ok: true, ...describePage(loaded, targetId) };
    }
    if (!target) throw changedTarget();
    const { targetId, page: { id: pageId } } = target;
    const current = await this.confirmTarget(run, signal, target);
    if (command.action === 'navigate' && command.url)
      return { ok: true, ...describePage(await this.navigate(run, signal, pageId, command.url), targetId) };
    if (command.action === 'screenshot') {
      const format = command.format ?? 'jpeg';
      const result = await this.call(run, signal, 'take_screenshot', {
        pageId, format, ...(format === 'jpeg' ? { quality: 75 } : {}),
      });
      await this.confirmTarget(run, signal, target);
      const mimeType: BrowserImage['mimeType'] = `image/${format}`;
      const image = result.content.find(entry => entry.type === 'image' && entry.mimeType === mimeType);
      if (image?.type !== 'image' || image.data.length > SCREENSHOT_MAX_BASE64_LENGTH ||
          !(format === 'png' ? image.data.startsWith('iVBORw0KGgo') : image.data.startsWith('/9j/')))
        throw new DailyChromeError('Chrome did not return a viewport image within the screenshot size limit.');
      return { ok: true, ...describePage(current, targetId), image: { data: image.data, mimeType } };
    }
    if (command.act) {
      const { name, args } = command.act;
      const result = await this.call(run, signal, name, { ...args, pageId }, name !== 'wait_for');
      if (name === 'wait_for') await this.confirmTarget(run, signal, target);
      const blockedByDialog = result.structuredContent?.dialog !== undefined;
      return {
        ok: true, targetId,
        ...(name === 'wait_for' ? { matched: true } : {}),
        ...(blockedByDialog ? { blockedByDialog: true } : {}),
        ...outcome(
          result.structuredContent?.openedPages,
          result.structuredContent?.navigatedToUrl,
        ),
      };
    }
    const result = await this.call(run, signal, 'take_snapshot', { pageId });
    await this.confirmTarget(run, signal, target);
    const snapshot = result.structuredContent?.snapshot;
    if (ownRecord(snapshot) && typeof snapshot.url === 'string' && chromeAddress(snapshot.url) !== chromeAddress(current.url))
      throw changedTarget();
    const maximum = Math.max(0, Math.min(command.maxChars ?? SNAPSHOT_MAX_CHARS, SNAPSHOT_MAX_CHARS));
    const tokens = command.query?.toLowerCase().split(/\s+/u).filter(Boolean) ?? [];
    const { text, truncated } = filterSnapshot(snapshot, tokens, maximum);
    return {
      ok: true,
      ...describePage(current, targetId),
      ...(command.action === 'text' ? { text } : { format: 'aria', snapshot: text }),
      ...(truncated ? { truncated } : {}),
    };
  }
}

export function createDailyChromeBrowser(deps: DailyChromeBrowserDependencies) {
  const browser = new DailyChromeBrowser(deps);
  return {
    state: browser.state.bind(browser),
    test: browser.test.bind(browser),
    prepare: browser.prepare.bind(browser),
    execute: browser.execute.bind(browser),
    cancel: browser.cancel.bind(browser),
    finishRun: browser.finishRun.bind(browser),
    invalidate: browser.invalidate.bind(browser),
    dispose: browser.dispose.bind(browser),
  };
}
