import { randomUUID } from 'node:crypto';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { type CallToolResult, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

import { sanitizeBrowserUrl } from '../browser/data/browserDataSanitizers';
import { isAppServerRecord } from '../clients/appServer/protocol/appServerProtocol';
import { ChromeBrowserTargetUnavailableError, describeChromeBrowserOutcome } from './chromeBrowserTurns';

interface DailyChromeBrowserDependencies {
  resolveRuntime: () => Promise<{ nodePath: string; entryPath: string }>;
}

interface ChromeRun {
  abort: AbortController;
  client?: Promise<Client>;
  targets: Map<string, number>;
  queue: Promise<unknown>;
}

interface ChromePage {
  id: number;
  url: string;
  title: string;
}

const MCP_TIMEOUT_MS = 45_000;
const NAVIGATION_TIMEOUT_MS = 25_000;
const SNAPSHOT_MAX_CHARS = 50_000;
const DEFAULT_WAIT_MS = 10_000;
const MAX_WAIT_MS = 25_000;
const SCREENSHOT_MAX_BASE64_LENGTH = Math.ceil((5 * 1024 * 1024) / 3) * 4;

const createRun = (): ChromeRun => ({
  abort: new AbortController(),
  targets: new Map(),
  queue: Promise.resolve(),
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

const redactSnapshotUrls = (text: string): string =>
  text.replace(/https?:\/\/[^\s"'<>]+/giu, sanitizeBrowserUrl);

function filterSnapshot(root: unknown, tokens: string[], maximum: number) {
  if (!isAppServerRecord(root)) throw new Error('Chrome did not return a searchable accessibility snapshot.');
  const pending: unknown[] = [root];
  const lines: string[] = [];
  let remaining = maximum;
  while (pending.length) {
    const node = pending.pop();
    if (!isAppServerRecord(node)) continue;
    const { id, name, role, children } = node;
    if (Array.isArray(children)) {
      for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
    }
    if (typeof id !== 'string' || typeof name !== 'string') continue;
    const label = name.toLowerCase();
    if (!tokens.every(token => label.includes(token))) continue;
    const line = `uid=${id} ${typeof role === 'string' ? `${role} ` : ''}${JSON.stringify(redactSnapshotUrls(name))}`;
    if (line.length + Number(lines.length > 0) > remaining) return { text: lines.join('\n'), truncated: true };
    remaining -= line.length + Number(lines.length > 0);
    lines.push(line);
  }
  return { text: lines.join('\n'), truncated: false };
}

const readUrl = (command: Record<string, unknown>): string => {
  const value = command.url ?? command.targetUrl;
  const url = typeof value === 'string' ? URL.parse(value.trim()) : null;
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Daily Chrome requires an HTTP(S) URL without embedded credentials.');
  }
  return url.href;
};

const readWebPage = (pages: ChromePage[], pageId: number): ChromePage => {
  const page = pages.find(item => item.id === pageId);
  const url = page && URL.parse(page.url);
  if (!page || (url?.protocol !== 'https:' && url?.protocol !== 'http:')) {
    throw new Error('This task’s Chrome page is closed or has left its supported web page.');
  }
  return page;
};

const describePage = (page: ChromePage, targetId: string) => ({
  targetId,
  url: sanitizeBrowserUrl(page.url),
  title: page.title.slice(0, 240),
});

const readAct = (command: Record<string, unknown>): Record<string, unknown> => {
  const request = command.request;
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Daily Chrome actions require a nested request.');
  }
  return request as Record<string, unknown>;
};

const requiredString = (value: unknown, name: string, allowEmpty = false): string => {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new Error(`Daily Chrome requires ${name}.`);
  }
  return value;
};

const isDefaultInputOption = (key: string, value: unknown): boolean =>
  (key === 'button' && value === 'left') ||
  (key === 'modifiers' && Array.isArray(value) && value.length === 0) ||
  ((key === 'slowly' || key === 'submit') && value === false) ||
  (key === 'delayMs' && value === 0);

const actCall = (request: Record<string, unknown>) => {
  const withKind = (name: string, args: Record<string, unknown>, supported: string[]) => {
    const acceptedKeys = ['kind', 'targetId', ...supported];
    if (Object.entries(request).some(([key, value]) =>
      !acceptedKeys.includes(key) && !isDefaultInputOption(key, value),
    )) throw new Error('This daily Chrome action does not support the requested input options.');
    return { name, args };
  };
  switch (request.kind) {
    case 'click':
      return withKind('click', {
        uid: requiredString(request.ref, 'a current snapshot ref'),
        ...(request.doubleClick === true ? { dblClick: true } : {}),
      }, ['ref', 'doubleClick']);
    case 'type':
      return withKind('fill', {
        uid: requiredString(request.ref, 'a current snapshot ref'),
        value: requiredString(request.text, 'input text', true),
      }, ['ref', 'text']);
    case 'press':
      return withKind('press_key', {
        key: requiredString(request.key, 'a key'),
      }, ['key']);
    case 'hover':
      return withKind('hover', { uid: requiredString(request.ref, 'a current snapshot ref') }, ['ref']);
    case 'drag':
      return withKind('drag', {
        from_uid: requiredString(request.startRef, 'a source snapshot ref'),
        to_uid: requiredString(request.endRef, 'a destination snapshot ref'),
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
      throw new Error('Daily Chrome supports click, type, press, hover, drag, and waiting for visible text.');
  }
};

/** Main supplies the authorized run; tool parameters never select a Chrome profile or MCP command. */
export class DailyChromeBrowser {
  private readonly runs = new Map<string, ChromeRun>();

  constructor(private readonly deps: DailyChromeBrowserDependencies) {}

  async testConnection(): Promise<void> {
    const runId = randomUUID();
    const run = createRun();
    this.runs.set(runId, run);
    try {
      await this.call(run, run.abort.signal, 'list_pages');
    } finally {
      await this.closeRun(runId);
    }
  }

  async runCommand(
    command: Record<string, unknown>,
    scope: { runId: string },
    signal: AbortSignal,
  ): Promise<unknown> {
    signal.throwIfAborted();
    const existing = this.runs.get(scope.runId);
    if (!existing && command.action === 'tabs') return { ok: true, tabs: [], tabCount: 0 };
    const run = existing ?? createRun();
    this.runs.set(scope.runId, run);
    const operationSignal = AbortSignal.any([signal, run.abort.signal]);
    const operation = run.queue.then(() => {
      operationSignal.throwIfAborted();
      return this.execute(run, command, operationSignal);
    });
    run.queue = operation.catch((): void => {});
    return operation;
  }

  async closeRun(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.delete(runId);
    run.abort.abort();
    const client = await run.client?.catch((): undefined => undefined);
    await client?.close();
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.runs.keys()].map(runId => this.closeRun(runId)));
  }

  private async connect(signal: AbortSignal): Promise<Client> {
    const { nodePath, entryPath } = await this.deps.resolveRuntime();
    signal.throwIfAborted();
    const transport = new StdioClientTransport({
      command: nodePath,
      args: [
        entryPath, '--autoConnect', '--page-id-routing', '--experimentalStructuredContent',
        '--no-usage-statistics', '--no-performance-crux', '--no-javascript-evaluation',
        '--no-file-navigations', '--no-source-maps',
        '--screenshot-max-width=1440', '--screenshot-max-height=1080',
      ],
      env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1' },
      stderr: 'ignore',
    });
    const client = new Client({ name: 'daily-chrome-browser', version: '1.0.0' });
    try {
      await client.connect(transport, { signal, timeout: MCP_TIMEOUT_MS });
      return client;
    } catch {
      await client.close();
      signal.throwIfAborted();
      throw new Error('The bundled Chrome connection could not start.');
    }
  }

  private async call(
    run: ChromeRun,
    signal: AbortSignal,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<CallToolResult> {
    signal.throwIfAborted();
    const pendingConnection = run.client ??= this.connect(signal);
    const client = await pendingConnection.catch((error: unknown) => {
      if (run.client === pendingConnection) run.client = undefined;
      throw error;
    });
    signal.throwIfAborted();
    let result: CallToolResult;
    try {
      // The SDK's return type also includes the legacy result schema, but this
      // request explicitly selects the current schema.
      result = await client.callTool({ name, arguments: args }, CallToolResultSchema, {
        signal, timeout: MCP_TIMEOUT_MS,
      }) as CallToolResult;
    } catch {
      signal.throwIfAborted();
      if (name === 'wait_for')
        throw new Error('Chrome could not confirm the wait condition before the connection ended.');
      throw new Error('Chrome lost the connection or timed out. Verify the page before repeating an action.');
    }
    signal.throwIfAborted();
    if (result.isError) {
      const error = readText(result);
      if (/connect to chrome|DevToolsActivePort|remote debugging|permission.*(denied|notification)/iu.test(error)) {
        throw new Error('Open Chrome, enable remote debugging in chrome://inspect/#remote-debugging, and approve Chrome’s connection prompt.');
      }
      if (name === 'wait_for')
        throw new Error('Chrome did not confirm that the requested text became visible.');
      throw new Error('Chrome could not complete the request. Check the task tab and refresh its snapshot before sending more input.');
    }
    return result;
  }

  private async navigate(run: ChromeRun, signal: AbortSignal, pageId: number, url: string) {
    const result = await this.call(run, signal, 'navigate_page', {
      pageId, type: 'url', url, timeout: NAVIGATION_TIMEOUT_MS,
    });
    // The pinned MCP reports some navigation failures in a successful RPC result.
    if (!readText(result).startsWith('Successfully navigated to ')) {
      throw new Error('Chrome could not confirm navigation. Check the tab before repeating the action.');
    }
    return readWebPage(readPages(result), pageId);
  }

  private async execute(run: ChromeRun, command: Record<string, unknown>, signal: AbortSignal) {
    if (command.action === 'status') {
      await this.call(run, signal, 'list_pages');
      return { enabled: true, running: true, browser: 'chrome', connection: 'cdp' };
    }
    if (command.action === 'tabs') {
      if (run.targets.size === 0) return { ok: true, tabs: [], tabCount: 0 };
      const pages = readPages(await this.call(run, signal, 'list_pages'));
      const tabs = Array.from(run.targets).flatMap(([targetId, id]) => {
        const page = pages.find(item => item.id === id);
        const url = page && URL.parse(page.url);
        return page && (url?.protocol === 'http:' || url?.protocol === 'https:')
          ? [{ ...describePage(page, targetId), suggestedTargetId: targetId, type: 'page' }]
          : [];
      });
      return { ok: true, tabs, tabCount: tabs.length };
    }
    if (command.action === 'open') {
      const url = readUrl(command);
      // The MCP reports the page inventory, not the created ID. Only our fresh marker
      // identifies the new page if the user's other tabs change during creation.
      const marker = `about:blank#${randomUUID()}`;
      const result = await this.call(run, signal, 'new_page', { url: marker, timeout: NAVIGATION_TIMEOUT_MS });
      const page = readPages(result).find(item => item.url === marker);
      if (!page) throw new Error('Chrome could not identify the newly opened task tab. Check Chrome before trying again.');
      const loaded = await this.navigate(run, signal, page.id, url);
      const targetId = randomUUID();
      run.targets.set(targetId, page.id);
      return { ok: true, ...describePage(loaded, targetId) };
    }
    if (!['snapshot', 'screenshot', 'text', 'navigate', 'act'].includes(String(command.action))) {
      throw new Error('Daily Chrome supports status, tabs, open, text, snapshot, screenshot, navigate, and act.');
    }
    const request = command.action === 'act' ? readAct(command) : command;
    const targetId = typeof request.targetId === 'string' ? request.targetId : '';
    const pageId = run.targets.get(targetId);
    if (pageId === undefined) {
      throw new ChromeBrowserTargetUnavailableError(
        !targetId.trim() && run.targets.size
          ? 'Daily Chrome requires the tab ID returned by open.'
          : 'Open a tab for this task in Chrome before trying to control it.',
      );
    }
    const action = command.action === 'act' ? actCall(request) : undefined;
    const url = command.action === 'navigate' ? readUrl(command) : undefined;
    if (command.selector !== undefined || command.frame !== undefined) {
      throw new Error('Daily Chrome observations do not support selecting a frame or region.');
    }
    if (command.action === 'screenshot' && (command.fullPage === true || command.labels === true ||
        command.ref !== undefined || command.element !== undefined))
      throw new Error('Daily Chrome captures the task tab viewport without element cropping or labels.');
    const current = readWebPage(readPages(await this.call(run, signal, 'list_pages')), pageId);
    if (url) return { ok: true, ...describePage(await this.navigate(run, signal, pageId, url), targetId) };
    if (command.action === 'screenshot') {
      const format = command.type === 'png' ? 'png' : 'jpeg';
      const result = await this.call(run, signal, 'take_screenshot', {
        pageId, format, ...(format === 'jpeg' ? { quality: 75 } : {}),
      });
      const mimeType = `image/${format}`;
      const image = result.content.find(entry => entry.type === 'image' && entry.mimeType === mimeType);
      if (image?.type !== 'image' || !image.data || image.data.length > SCREENSHOT_MAX_BASE64_LENGTH)
        throw new Error('Chrome did not return a viewport image within the screenshot size limit.');
      return {
        content: [{ type: 'image', data: image.data, mimeType }],
        details: { ok: true, targetId },
      };
    }
    if (action) {
      const result = await this.call(run, signal, action.name, { ...action.args, pageId });
      const blockedByDialog = result.structuredContent?.dialog !== undefined;
      return {
        ok: true, targetId,
        ...(action.name === 'wait_for' ? { matched: true } : {}),
        ...(blockedByDialog ? { blockedByDialog: true } : {}),
        ...describeChromeBrowserOutcome(
          result.structuredContent?.openedPages,
          result.structuredContent?.navigatedToUrl,
        ),
      };
    }
    const result = await this.call(run, signal, 'take_snapshot', { pageId });
    const maximum = typeof command.maxChars === 'number' && Number.isSafeInteger(command.maxChars)
      ? Math.max(0, Math.min(command.maxChars, SNAPSHOT_MAX_CHARS)) : SNAPSHOT_MAX_CHARS;
    const tokens = command.action === 'snapshot' && typeof command.query === 'string'
      ? command.query.toLowerCase().split(/\s+/u).filter(Boolean) : [];
    const body = tokens.length ? '' : redactSnapshotUrls(readText(result));
    const { text, truncated } = tokens.length
      ? filterSnapshot(result.structuredContent?.snapshot, tokens, maximum)
      : { text: body.slice(0, maximum), truncated: body.length > maximum };
    return {
      ok: true,
      ...describePage(current, targetId),
      ...(command.action === 'text' ? { text } : { format: 'aria', snapshot: text }),
      ...(truncated ? { truncated } : {}),
    };
  }
}
