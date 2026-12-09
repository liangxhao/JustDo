import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { enrichSessionExportFailures } from './historyFailures';
import { writeSessionExportHtmlFile } from './writeHtml';

let directory: string;
let destination: string;
const session = { title: '对话示例', createdAt: 1 };
const earlier = { role: 'user', content: '较早一页', __openclaw: { id: 'earlier' } };
const later = { role: 'assistant', content: 'later', __openclaw: { id: 'later' } };
const signal = new AbortController().signal;
const managedFile = '/api/chat/media/outgoing/agent%3Amain%3Achat/64e9a801-653b-406e-8905-0540175f10de/full';

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-export-html-test-'));
  destination = path.join(directory, 'history.html');
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

test('writes HTML pages in chat order and preserves UTF-8 across staging chunks', async () => {
  const longMessage = `跨页消息开头${'段'.repeat(22_000)}跨页消息结尾`;
  await writeSessionExportHtmlFile({
    destination,
    session,
    language: 'zh',
    signal,
    assertCurrent: () => {},
    readHistory: async onPage => {
      await onPage([{ role: 'user', content: longMessage }, later]);
      await onPage([earlier]);
      return { runtimeSessionId: 'physical-id', model: 'model-id' };
    },
  });

  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).toMatch(/^<!doctype html>/i);
  expect(exported).toContain(session.title);
  expect(exported).toContain('较早一页');
  expect(exported).toContain(longMessage);
  expect(exported).toContain('later');
  expect(exported.indexOf('较早一页')).toBeLessThan(exported.indexOf('跨页消息开头'));
  expect(exported.indexOf('跨页消息结尾')).toBeLessThan(exported.indexOf('later'));
  expect(exported).not.toContain('physical-id');
  expect(await fs.readdir(directory)).toEqual(['history.html']);
});

test('omits history cleared by a normal reset while retaining Plan history across pages', async () => {
  const reset = { role: 'system', __openclaw: { kind: 'reset' } };
  const writingProgress: Array<[number, number]> = [];

  await writeSessionExportHtmlFile({
    destination,
    session,
    language: 'en',
    signal,
    assertCurrent: () => {},
    onWritingProgress: (completed, total) => writingProgress.push([completed, total]),
    readHistory: async onPage => {
      await onPage([reset, { role: 'assistant', content: 'Plan implementation' }]);
      await onPage([{ role: 'assistant', content: [
        { type: 'toolCall', id: 'plan', name: 'present_plan', arguments: { plan: 'Retained Plan' } },
      ] }]);
      await onPage([
        { role: 'user', content: 'Cleared history' },
        { role: 'toolResult', toolName: 'present_plan', content: 'Unpaired Plan result' },
        reset,
        { role: 'user', content: 'New history' },
      ]);
    },
  });

  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).not.toContain('Cleared history');
  expect(exported).not.toContain('Unpaired Plan result');
  expect(exported).toContain('New history');
  expect(exported).toContain('Retained Plan');
  expect(exported).toContain('Plan implementation');
  expect(writingProgress).toEqual([[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
});

test('groups commentary and one tool disclosure across two HTML history pages', async () => {
  await writeSessionExportHtmlFile({
    destination,
    session,
    language: 'zh',
    signal,
    assertCurrent: () => {},
    readHistory: async onPage => {
      await onPage([
        { role: 'toolResult', runId: 'run-a', toolCallId: 'call-a', content: '匹配的工具结果', isError: true },
        { role: 'assistant', runId: 'run-a', phase: 'final_answer', content: '最终答复' },
      ]);
      await onPage([
        { role: 'assistant', runId: 'run-a', phase: 'commentary', content: '先检查输入' },
        { role: 'assistant', runId: 'run-a', content: [
          { type: 'toolCall', id: 'call-a', name: 'exec', arguments: { command: '匹配的工具参数' } },
        ] },
      ]);
    },
  });

  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).toContain('展开处理过程');
  expect(exported).toContain('收起处理过程');
  expect(exported.match(/<details class="process-item">/gu)).toHaveLength(1);
  expect(exported).toMatch(/class="process-commentary"[\s\S]*先检查输入[\s\S]*匹配的工具参数[\s\S]*匹配的工具结果[\s\S]*最终答复/u);
  expect(exported).toContain('aria-label="错误"');
});

test('folds the compaction before a visible delivery mirror across HTML history pages', async () => {
  const compacted = {
    role: 'system',
    __openclaw: { kind: 'compaction', tokensBefore: 12_000, tokensAfter: 4_000, summary: 'Preserved decisions' },
  };
  const reply = {
    role: 'assistant', content: 'Final answer', provider: 'openclaw', model: 'delivery-mirror',
    openclawDeliveryMirror: { kind: 'channel-final', sourceMessageId: 'source-reply' },
  };
  await writeSessionExportHtmlFile({
    destination, session, language: 'en', signal, assertCurrent: () => {},
    readHistory: async onPage => {
      await onPage([reply, { role: 'system', __openclaw: { kind: 'compaction' } }]);
      await onPage([
        earlier,
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'Checking the result' }] },
        compacted,
      ]);
    },
  });

  const { window } = new JSDOM(await fs.readFile(destination, 'utf8'));
  try {
    const { document } = window;
    const process = document.querySelector<HTMLDetailsElement>('main > details.process')!;
    const [beforeReply, afterReply] = document.querySelectorAll('.compaction-divider');
    expect(beforeReply.closest('details.process')).toBe(process);
    expect(afterReply.closest('details.process')).toBeNull();
    expect(process.textContent).toContain('Checking the result');
    expect(document.querySelector('main > .message.assistant .bubble')?.textContent).toContain(reply.content);

    const summary = beforeReply.querySelector<HTMLDetailsElement>('details.compaction-details')!;
    const toggle = process.querySelector('summary')!;
    expect(process.open).toBe(false);
    toggle.click();
    expect(process.open).toBe(true);
    expect(summary.open).toBe(false);
    summary.querySelector('summary')!.click();
    expect(summary.open).toBe(true);
    expect(summary.querySelector('.compaction-summary')?.textContent).toBe('Preserved decisions');
    toggle.click();
    expect(process.open).toBe(false);
  } finally {
    window.close();
  }
});

test.each([
  { source: 'saved commentary', following: [{ role: 'assistant', phase: 'commentary', content: '已核对导出内容。' }] },
  { source: 'a saved stream segment', following: [
    { role: 'assistant', openclawStreamFallback: { source: 'segment' }, content: '已核对导出内容。' },
  ] },
  { source: 'the last text of a tool-use message', following: [{
    role: 'assistant', stopReason: 'toolUse', content: [
      { type: 'text', text: '已核对导出内容。', textSignature: '{"v":1,"id":"reply","phase":"final_answer"}' },
      { type: 'toolCall', id: 'inspect', name: 'read', arguments: { path: 'report.txt' } },
    ],
  }] },
  { source: 'an answer following an empty system record', following: [
    { role: 'system', content: [] },
    { role: 'assistant', content: '已核对导出内容。' },
  ] },
])('folds compaction before $source', async ({ following }) => {
  await writeSessionExportHtmlFile({
    destination, session, language: 'zh', signal, assertCurrent: () => {},
    readHistory: async onPage => {
      await onPage([
        ...following,
        { role: 'user', content: '继续下一个任务。' },
      ]);
      await onPage([
        earlier,
        { role: 'assistant', content: [{ type: 'thinking', thinking: '检查当前任务。' }] },
        { role: 'system', __openclaw: { kind: 'compaction', summary: '保留导出决策。' } },
      ]);
    },
  });

  const { window } = new JSDOM(await fs.readFile(destination, 'utf8'));
  try {
    const { document } = window;
    const process = document.querySelector<HTMLDetailsElement>('main > details.process')!;
    const divider = document.querySelector('.compaction-divider')!;
    expect(divider.closest('details.process')).toBe(process);
    expect(process.textContent).toContain('检查当前任务。');
    expect(document.body.textContent).toContain('已核对导出内容。');
    expect(process.open).toBe(false);
    process.querySelector('summary')!.click();
    expect(process.open).toBe(true);
    expect(divider.textContent).toContain('保留导出决策。');
    process.querySelector('summary')!.click();
    expect(process.open).toBe(false);
  } finally {
    window.close();
  }
});

test('places a diagnostic after its last staged source and only reuses a covering receipt from the same run', async () => {
  const failure = (id: string, runId: string, content: string) => ({
    role: 'assistant', stopReason: 'error', content, __openclaw: { id, runId },
  });
  const detail = 'Duplicate native diagnostic';
  const covered = 'Covered native diagnostic';
  const sameTextOtherRun = 'Different run with the same cause';
  const receipt = (runId: string, content: string) => ({
    role: 'custom', customType: 'run-failed-before-reply', runId, content,
  });
  const project = (rows: readonly unknown[]) => enrichSessionExportFailures(rows, {
    sessionId: 'native-id',
    request: async () => ({
      sessionId: 'native-id',
      failureDetails: {
        shared: { errorMessage: detail, emptyContent: false },
        covered: { errorMessage: covered, emptyContent: false },
        independent: { errorMessage: sameTextOtherRun, emptyContent: false },
      },
    }),
  });
  await writeSessionExportHtmlFile({
    destination, session, language: 'en', signal, assertCurrent: () => {},
    readHistory: async onPage => {
      await onPage(await project([
        failure('shared', 'run-1', 'Latest partial reply'),
        failure('covered', 'run-2', 'Keep the covered source reply'),
        failure('independent', 'run-3', 'Keep the independent source reply'),
        receipt('run-2', `Original receipt.\n${covered}`),
        receipt('run-4', sameTextOtherRun),
      ]));
      await onPage(await project([
        failure('shared', 'run-1', 'Earlier partial reply'),
      ]));
    },
  });

  const exported = await fs.readFile(destination, 'utf8');
  expect(exported.match(/class="message message-error"/gu)).toHaveLength(4);
  expect(exported.split(detail)).toHaveLength(2);
  expect(exported.indexOf(detail)).toBeGreaterThan(exported.indexOf('Latest partial reply'));
  expect(exported).toContain('Earlier partial reply');
  expect(exported).toContain('Keep the covered source reply');
  expect(exported.split(covered)).toHaveLength(2);
  expect(exported.split(sameTextOtherRun)).toHaveLength(3);
});

test('preserves an existing HTML file if the session changes before publication', async () => {
  await fs.writeFile(destination, 'original');
  let assertions = 0;

  await expect(writeSessionExportHtmlFile({
    destination,
    session,
    language: 'zh',
    signal,
    assertCurrent: () => {
      if (++assertions > 1) throw new Error('changed');
    },
    readHistory: async onPage => onPage([later]),
  })).rejects.toThrow('changed');

  expect(await fs.readFile(destination, 'utf8')).toBe('original');
  expect(await fs.readdir(directory)).toEqual(['history.html']);
});

test.each([
  ['succeeds', undefined, 'Session export staged file changed'],
  ['fails', 'native history changed', 'native history changed'],
])('keeps replacement and recovery files when final history verification %s', async (_result, verificationError, failure) => {
  await fs.writeFile(destination, 'previous export');
  const recovered = path.join(directory, 'recovered.html');
  let replacement = '';

  await expect(writeSessionExportHtmlFile({
    destination, session, language: 'en', signal, assertCurrent: () => {},
    readHistory: async onPage => onPage([later]),
    beforePublish: async () => {
      const stagedName = (await fs.readdir(directory)).find(name => name.startsWith('.session-export-'));
      if (!stagedName) throw new Error('No staged HTML');
      replacement = path.join(directory, stagedName);
      await fs.rename(replacement, recovered);
      await fs.writeFile(replacement, 'file made by another process', { flag: 'wx' });
      if (verificationError) throw new Error(verificationError);
    },
  })).rejects.toThrow(failure);

  expect(await fs.readFile(destination, 'utf8')).toBe('previous export');
  expect(await fs.readFile(recovered, 'utf8')).toMatch(/^<!doctype html>/i);
  expect(await fs.readFile(replacement, 'utf8')).toBe('file made by another process');
});

test('shares one local copy for equivalent file links and deliveries while retaining distinct workspace paths', async () => {
  const cwd = path.join(directory, 'workspace');
  const filename = '年度 报告.pdf';
  const firstFile = path.join(cwd, 'reports', filename);
  const secondFile = path.join(cwd, 'archive', filename);
  const outside = path.join(directory, 'private.pdf');
  await fs.mkdir(path.dirname(firstFile), { recursive: true });
  await fs.mkdir(path.dirname(secondFile), { recursive: true });
  await fs.writeFile(firstFile, 'current report');
  await fs.writeFile(secondFile, 'older report');
  await fs.writeFile(outside, 'private bytes');
  const readSources: string[] = [];

  await writeSessionExportHtmlFile({
    destination,
    session: { ...session, cwd },
    language: 'zh',
    signal,
    assertCurrent: () => {},
    readAttachment: async source => {
      readSources.push(source);
      return { bytes: Buffer.from('current report'), filename, mimeType: 'application/pdf' };
    },
    readHistory: async onPage => onPage([{
      role: 'assistant',
      content: `[当前报告](./reports/${encodeURIComponent(filename)})\n\n` +
        `[历史报告](./archive/${encodeURIComponent(filename)})\n\n` +
        `[外部文件](${pathToFileURL(outside).href})`,
      attachments: [{ url: pathToFileURL(firstFile).href, fileName: filename }],
      openclawDelivery: { mediaUrls: [managedFile] },
    }]),
  });

  const names = await fs.readdir(directory);
  const sidecar = names.find(name => name.startsWith('history_files-'))!;
  const exported = await fs.readFile(destination, 'utf8');
  const currentLink = `href="${sidecar}/workspace/reports/${encodeURIComponent(filename)}"`;
  expect(exported.split(currentLink)).toHaveLength(2);
  expect(exported).toContain(`href="${sidecar}/workspace/archive/${encodeURIComponent(filename)}"`);
  expect(exported).toContain('外部文件');
  expect(exported).not.toContain(pathToFileURL(outside).href);
  expect(exported).not.toContain(managedFile);
  expect(readSources).toEqual([managedFile]);
  const copies = path.join(directory, sidecar);
  expect(await fs.readdir(copies)).toEqual(['workspace']);
  expect(await fs.readFile(path.join(copies, 'workspace', 'reports', filename), 'utf8')).toBe('current report');
  expect(await fs.readFile(path.join(copies, 'workspace', 'archive', filename), 'utf8')).toBe('older report');
});

test('merges cached native deliveries with matching workspace links and previews', async () => {
  const cwd = path.join(directory, 'workspace');
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(cwd, 'report.pdf'), 'report');
  await fs.writeFile(path.join(cwd, 'preview.png'), 'preview');
  const managedPreview = managedFile.replace('64e9a801', '64e9a802');
  const readAttachment = vi.fn(async (source: string) => source === managedFile
    ? { filename: 'report.pdf', bytes: Buffer.from('report'), mimeType: 'application/pdf' }
    : { filename: 'preview.png', bytes: Buffer.from('preview'), mimeType: 'image/png' });
  const openclawDelivery = { mediaUrls: [managedFile, managedPreview] };

  await writeSessionExportHtmlFile({
    destination, session: { ...session, cwd }, language: 'en', signal,
    assertCurrent: () => {},
    readAttachment,
    readHistory: async onPage => onPage([
      { role: 'assistant', content: 'Earlier delivery', openclawDelivery },
      { role: 'assistant', content: '[Report](report.pdf)\n\n![Preview](preview.png)', openclawDelivery },
    ]),
  });

  const exported = await fs.readFile(destination, 'utf8');
  const latest = exported.slice(exported.lastIndexOf('<article class="message assistant"'));
  expect(latest.match(/<a [^>]*\sdownload(?=[\s=>])/gu)).toHaveLength(2);
  expect(latest.match(/<img [^>]*src="[^"]*preview\.png"/gu)).toHaveLength(1);
  expect(readAttachment).toHaveBeenCalledTimes(2);
});

test('puts a matched native delivery on the original document card across pages', async () => {
  const cwd = path.join(directory, 'workspace');
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(cwd, 'report.pdf'), 'workspace version');
  const report = {
    role: 'assistant', content: 'Generated a report.\n\n1. MEDIA: report.pdf',
    __openclaw: { id: 'original', seq: 1, runId: 'run' },
  };
  const delivered = {
    role: 'assistant', provider: 'openclaw', model: 'gateway-injected', idempotencyKey: 'run:assistant-media:1',
    __openclaw: { id: 'delivery', seq: 2, runId: 'run' },
    content: [{ type: 'attachment', attachment: {
      kind: 'document', url: managedFile, label: 'report.pdf', mimeType: 'application/pdf',
    } }],
  };
  const later = { role: 'user', content: 'Keep both versions' };
  await writeSessionExportHtmlFile({
    destination, session: { ...session, cwd }, sessionKey: 'agent:main:chat', language: 'en', signal,
    assertCurrent: () => {},
    readAttachment: async () => ({ filename: 'report.pdf', bytes: Buffer.from('delivered version') }),
    readHistory: async onPage => {
      await onPage([delivered, later]);
      await onPage([report]);
    },
  });

  const exported = await fs.readFile(destination, 'utf8');
  expect(exported.match(/<article class="message assistant"/gu)).toHaveLength(1);
  expect(exported.match(/class="attachment-card-name"[^>]*>report\.pdf</gu)).toHaveLength(1);
  expect(exported).toContain('class="attachment-list-marker" aria-hidden="true">1.');
  expect(exported).toMatch(/href="[^"/]+\/workspace\/report\.pdf"/u);
  expect(exported).toMatch(/href="[^"/]+\/attachments\/report\.pdf"/u);
  expect(exported).not.toContain(managedFile);
});

test('cancellation while resolving attachments discards only the unpublished export files', async () => {
  const oldSidecar = path.join(directory, 'history_files-old');
  await fs.mkdir(oldSidecar);
  await fs.writeFile(path.join(oldSidecar, 'report.pdf'), 'previous copy');
  await fs.writeFile(destination, 'previous HTML');
  const controller = new AbortController();
  const second = managedFile.replace('64e9a801', '64e9a802');
  let copiedFirst = false;

  await expect(writeSessionExportHtmlFile({
    destination,
    session,
    language: 'en',
    signal: controller.signal,
    assertCurrent: () => controller.signal.throwIfAborted(),
    readAttachment: async source => {
      if (source === second) {
        const pending = (await fs.readdir(directory)).find(name =>
          name !== 'history_files-old' && name.startsWith('history_files-'));
        copiedFirst = Boolean(pending && await fs.readFile(
          path.join(directory, pending, 'attachments', 'report.pdf'), 'utf8',
        ) === 'first copy');
        controller.abort();
        return;
      }
      return { bytes: Buffer.from('first copy'), filename: 'report.pdf' };
    },
    readHistory: async onPage => onPage([{
      role: 'assistant',
      content: 'Files',
      openclawDelivery: { mediaUrls: [managedFile, second] },
    }]),
  })).rejects.toThrow();

  expect(copiedFirst).toBe(true);
  expect(await fs.readdir(directory)).toEqual(['history.html', 'history_files-old']);
  expect(await fs.readFile(destination, 'utf8')).toBe('previous HTML');
  expect(await fs.readFile(path.join(oldSidecar, 'report.pdf'), 'utf8')).toBe('previous copy');
});

test('does not publish links into a replaced attachment directory or remove the replacement', async () => {
  await fs.writeFile(destination, 'previous HTML');
  const second = managedFile.replace('64e9a801', '64e9a802');
  let replacement = '';

  await expect(writeSessionExportHtmlFile({
    destination,
    session,
    language: 'en',
    signal,
    assertCurrent: () => {},
    readAttachment: async source => {
      if (source === second) {
        const pending = (await fs.readdir(directory)).find(name => name.startsWith('history_files-'))!;
        replacement = path.join(directory, pending);
        await fs.rename(replacement, path.join(directory, 'moved'));
        await fs.mkdir(replacement);
        await fs.writeFile(path.join(replacement, 'unrelated.txt'), 'keep');
        return;
      }
      return { bytes: Buffer.from('first copy'), filename: 'report.pdf' };
    },
    readHistory: async onPage => onPage([{
      role: 'assistant',
      content: 'Files',
      openclawDelivery: { mediaUrls: [managedFile, second] },
    }]),
  })).rejects.toThrow('destination changed');

  expect(await fs.readFile(destination, 'utf8')).toBe('previous HTML');
  expect(await fs.readFile(path.join(replacement, 'unrelated.txt'), 'utf8')).toBe('keep');
});
