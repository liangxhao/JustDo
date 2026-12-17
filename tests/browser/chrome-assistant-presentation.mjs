import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { assembleChromeExtension } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';
import { ChromeExtensionStream } from '../../plugins/chrome-extensions/browser-control/conversation-overlay/modules/sidepanel-stream.js';
import { chromeDisplayThread, isSettledTurnNotification, messagesFromThread } from '../../plugins/chrome-extensions/browser-control/conversation-overlay/modules/sidepanel-state.js';
import { normalizeInput, publicReceipt } from '../../plugins/chrome-extensions/browser-control/conversation-overlay/modules/web-launch-security.js';

const user = (id, text) => ({ id, type: 'userMessage', content: [{ type: 'text', text }] });
const answer = (id, text) => ({ id, type: 'agentMessage', text });
const thread = (id, ...items) => ({ id, turns: [{ id: 'persisted-turn', items }] });

test('Chrome history replaces optimistic inputs only on the confirmed native identity', () => {
  const stream = new ChromeExtensionStream('thread');
  stream.start('Identical prompt', undefined, 'second', 100);
  stream.setHistory(thread('thread', user('first-native', 'Identical prompt')));
  assert.equal(stream.project().turns.length, 2);

  assert.equal(stream.finishSubmission('second', 'second-native'), true);
  assert.equal(stream.accept({ threadId: 'thread', event: { runId: 'first-native' }, display: thread('thread') }), false);
  assert.equal(stream.accept({ threadId: 'thread', event: { runId: 'second-native' }, sequence: 3,
    display: { ...thread('thread', user('first-native', 'Identical prompt'), user('second-native', 'Identical prompt')),
      activity: { stage: 'responding', startedAt: 100 } },
  }), true);
  assert.equal(stream.accept({ threadId: 'thread', event: { runId: 'second-native' }, sequence: 2,
    display: thread('thread', user('first-native', 'Identical prompt')),
  }), false);
  assert.equal(stream.project().turns.length, 1);
  assert.deepEqual(stream.project().turns[0].items.map(item => item.id), ['first-native', 'second-native']);
});

test('Chrome keeps the final answer outside completed process details and retains original attachment references', () => {
  const reasoning = { id: 'thinking', type: 'reasoning', summary: ['Reasoning'], status: 'completed' };
  const tool = { id: 'tool', type: 'toolCall', toolName: 'browser', input: { action: 'screenshot' }, status: 'completed',
    attachments: [{ name: 'shot.png', mediaType: 'image/png', source: 'attachment:tool:0' }] };
  const prompt = { ...user('native', ''), attachments: [
    { name: 'draft.pdf', mediaType: 'application/pdf', source: 'attachment:native:0' },
  ] };
  const rows = messagesFromThread(thread('thread', prompt, reasoning, tool, answer('final', 'Done')));
  assert.equal(rows[0].rawMessage.content[0].attachment.url, 'attachment:native:0');
  const screenshot = rows.find(row => row.rawMessage?.content?.[0]?.attachment?.url === 'attachment:tool:0');
  assert.ok(screenshot?.display.keepVisible);
  assert.equal(rows.at(-1).text, 'Done');
  assert.equal(rows.at(-1).role, 'assistant');
  assert.equal(isSettledTurnNotification({ threadId: 'thread', turn: {
    id: 'native', status: 'interrupted', executionSettled: false,
  } }), false);
});

test('Chrome folds questions with their exact native answers and keeps an ambiguous receipt as a tool', () => {
  const questions = [{ id: 'detail', question: 'Which report?' }, { id: 'date', question: 'Which month?' }];
  const answers = [{ id: 'date', selected: ['December'] }, { id: 'detail', selected: [], custom: 'Budget' }];
  const tool = { id: 'question', type: 'toolCall', toolName: 'ask_user_question', status: 'completed',
    input: JSON.stringify({ questions }), output: JSON.stringify({ answers }) };
  const rows = output => messagesFromThread(thread('thread', user('native', 'Prepare the report'),
    { ...tool, output }, answer('final', 'Done')));

  const group = rows(tool.output)[1];
  assert.equal(group.role, 'completed-process');
  assert.equal(group.items[0].role, 'question-presentation');
  assert.deepEqual(group.items[0].item.questionResult, { questions, answers: answers.toReversed() });

  const ambiguous = rows(JSON.stringify({ answers: [answers[0], answers[0]] }))[1];
  assert.equal(ambiguous.items[0].role, 'process');
  assert.equal(ambiguous.items[0].items[0].name, 'ask_user_question');
});

test('Chrome resumes native compaction activity and renders only reported progress receipts', () => {
  const stream = new ChromeExtensionStream('thread');
  stream.bindRun('native', 100);
  const initial = thread('thread', user('native', 'Continue'));
  const start = { ...initial, activity: { stage: 'compacting', startedAt: 120 } };
  stream.setHistory(chromeDisplayThread({ id: 'thread', chrome: { display: start } }));
  assert.deepEqual(stream.project().activity, start.activity);
  assert.deepEqual(messagesFromThread(stream.project()).map(row => row.role), ['user']);

  const compaction = { id: 'compaction:step', type: 'systemMessage', status: 'completed', display: { kind: 'compaction' },
    rawMessage: { role: 'system', compaction: { kind: 'compaction', summary: 'Kept context', shadowedTokens: 18 } } };
  const tasks = [{ content: 'Review the report', status: 'in_progress' }];
  const progress = { id: 'todo:20', type: 'systemMessage', display: { kind: 'todo-progress', tasks } };
  const ordinaryTool = { type: 'toolCall', id: 'api-tool', toolName: 'todo_write', status: 'completed',
    input: { todos: tasks }, output: 'Native tool details' };
  const settled = thread('thread', user('native', 'Continue'), compaction, ordinaryTool, progress, answer('answer', 'Done'));
  assert.equal(stream.accept({ threadId: 'thread', event: { runId: 'native' }, sequence: 2, display: settled }), true);
  assert.equal(stream.project().activity.stage, 'responding');
  assert.equal(stream.project().activity.startedAt, 100);
  stream.finishCompleted();
  const rows = messagesFromThread(stream.project());
  assert.deepEqual(rows.map(row => row.role), ['user', 'completed-process', 'assistant']);
  assert.deepEqual(rows[1].items.map(row => row.role), ['compaction', 'process', 'todo-progress']);
  assert.deepEqual(rows[1].items[2].tasks, tasks);
  assert.equal(rows[1].items[1].items[0].output, 'Native tool details');
  assert.equal(rows[1].items[0].rawMessage.compaction.shadowedTokens, 18);
});

test('website SDK validates the intended input fields without accepting privileged pane options', () => {
  assert.deepEqual(normalizeInput({ prompt: '请分析此报告', context: { text: '用户指定上下文' }, mode: 'send', result: 'none' }), {
    prompt: '请分析此报告', context: { text: '用户指定上下文' }, mode: 'send', result: 'none',
  });
  assert.equal(normalizeInput({ prompt: 'Read', permissionMode: 'full', cwd: 'C:/' }), null);
  const receipt = {
    requestId: 'browser-request',
    launchId: 'launch',
    receiptRevision: 1,
    request: { status: 'submitted' },
    execution: { status: 'completed', executionSettled: false },
    output: { status: 'available', text: 'Only the confirmed result', localPath: 'private folder' },
    delivery: { status: 'connected' },
    nativeRunId: 'private-id',
  };
  assert.deepEqual(publicReceipt(receipt, true).output, { status: 'available' });
  receipt.execution.executionSettled = true;
  const published = publicReceipt(receipt, true);
  assert.deepEqual(published.output, { status: 'available', text: 'Only the confirmed result', format: 'text' });
  assert.equal('nativeRunId' in published, false);
  assert.deepEqual(publicReceipt(receipt).output, { status: 'available' });
});

test('Chrome assembly keeps its extension key and selects exactly one Native Messaging host', async () => {
  const testRoot = resolve(import.meta.dirname, '../../build');
  await mkdir(testRoot, { recursive: true });
  const directory = await mkdtemp(join(testRoot, 'chrome-assistant-test-'));
  assert.equal(dirname(resolve(directory)), testRoot);
  try {
    for (const type of ['development', 'packaged']) {
      const out = join(directory, type);
      await assembleChromeExtension(out, { nativeHost: type });
      const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
      const files = await readdir(out);
      const worker = await readFile(join(out, 'background.js'), 'utf8');
      const host = type === 'development' ? 'com.browser_control.harness_dev' : 'com.browser_control.harness';
      assert.ok(worker.includes('NATIVE_HOST = "' + host + '"'), 'Compiled chat/native host matches the build');
      assert.ok(manifest.key && manifest.permissions.includes('sidePanel'));
      assert.equal(manifest.action.default_popup, undefined);
      assert.ok(['chrome-assistant.js', 'sidepanel.html', 'options.html'].every(name => files.includes(name)));
      const sdk = await readFile(join(out, 'chrome-assistant.js'), 'utf8');
      assert.match(sdk, /chromeAssistant/);
      assert.doesNotMatch(sdk, /__CHROME_ASSISTANT_EXTENSION_ID__|\bimport\s.+\sfrom\s/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
