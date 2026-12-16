import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import type { SessionView } from '../../src/shared/protocol.js';

export const titleScenarios = {
  delayed: '请整理采购项目的交付说明',
  generated: '采购交付清单',
  failed: '请准备会议纪要',
  superseded: '请整理每日进度',
};

export function sessionTitleRequestContent(messages: readonly { role: string; content: unknown }[]) {
  if (messages.length !== 2 || messages[0].role !== 'system' || messages[1].role !== 'user') return;
  const { content } = messages[1];
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.find(part => part.type === 'text')?.text : undefined;
  const prefix = 'Generate the session title from this JSON array of human messages:\n';
  return typeof text === 'string' && text.startsWith(prefix) ? text.slice(prefix.length) : undefined;
}

export async function verifySessionTitles({ run, click, check, send, reply, restart, profiles, titleRequests,
  releaseDelayedTitle, releaseSupersededTitle }: {
  run: <T = void>(code: string) => Promise<T>;
  click: (selector: string) => Promise<void>;
  check: (step: string, expression: string, timeout?: number) => Promise<void>;
  send: (text: string) => Promise<void>;
  reply: (turn: number) => Promise<string>;
  restart: () => Promise<void>;
  profiles: string;
  titleRequests: string[];
  releaseDelayedTitle: () => void;
  releaseSupersededTitle: () => void;
}) {
  const state = () => run<SessionView>('window.harness.state()');
  const row = (id: string) => `[data-session-id="${id}"]`;
  const displayed = (id: string, title: string) =>
    `q(${JSON.stringify(row(id) + ' span')})?.textContent === ${JSON.stringify(title)}`;
  const heading = (title: string) => `q('.room header strong')?.textContent === ${JSON.stringify(title)}`;
  const fresh = async () => {
    await click('#new-session:enabled');
    await check('new conversation for title verification', "q('#prompt:enabled') && !root");
    return (await state()).sessionId;
  };
  const rename = (active: string, target: string, title: string) => run(`window.harness.manage(
    ${JSON.stringify(active)}, ${JSON.stringify(target)}, ${JSON.stringify({ type: 'rename', title })})`);

  const delayed = await fresh();
  await run("input('#prompt', 'Draft only')");
  assert.ok(!(await state()).sessions?.some(session => session.id === delayed));
  await send(titleScenarios.delayed);
  await reply(1);
  assert.ok(titleRequests.includes(titleScenarios.delayed));
  await check('native fallback appears before the title request completes',
    `${displayed(delayed, titleScenarios.delayed)} && ${heading(titleScenarios.delayed)}`);
  await fresh();
  releaseDelayedTitle();
  await check('the generated title updates the inactive conversation', displayed(delayed, titleScenarios.generated));
  await click(row(delayed));
  await check('the conversation can reopen as its title request finishes',
    `q('#prompt:enabled') && ${heading(titleScenarios.generated)}`);

  const failed = await fresh();
  await send(titleScenarios.failed);
  await reply(1);
  assert.ok(titleRequests.includes(titleScenarios.failed));
  await check('a failed title request leaves the native fallback',
    `${displayed(failed, titleScenarios.failed)} && ${heading(titleScenarios.failed)}`);

  const manuallyNamed = await fresh();
  await send(titleScenarios.superseded);
  await reply(1);
  assert.ok(titleRequests.includes(titleScenarios.superseded));
  await rename(manuallyNamed, manuallyNamed, '我的进度记录');
  releaseSupersededTitle();
  await check('renaming preserves the user title while the model request finishes',
    `${displayed(manuallyNamed, '我的进度记录')} && ${heading('我的进度记录')}`);
  const message = (await state()).messages.find(item => item.role === 'user');
  assert.ok(message);
  const deleteLast = { type: 'delete-message', messageId: message.id };
  await run(`window.harness.manage('${manuallyNamed}', '${manuallyNamed}', ${JSON.stringify(deleteLast)})`);
  await check('deleting the last turn preserves a manually assigned title',
    `q('#prompt:enabled') && !root && ${displayed(manuallyNamed, '我的进度记录')}`);

  const current = await fresh();
  await restart();
  await check('main conversation ready after title verification restart', "q('#prompt:enabled')", 60_000);
  const matches = await run<{ id: string; messageId?: string }[]>(
    `window.harness.search('${current}', '${titleScenarios.generated}')`);
  assert.deepEqual(matches, [{ id: delayed, snippet: '' }]);
  await check('titles are restored before opening archived or inactive conversations', `q('#prompt:enabled') &&
    ${displayed(delayed, titleScenarios.generated)} && ${displayed(failed, titleScenarios.failed)} &&
    ${displayed(manuallyNamed, '我的进度记录')}`, 60_000);
  assert.equal((await state()).sessionId, current);
  await rename(current, delayed, '离线会话改名');
  await check('native rename of an unopened session updates its row', displayed(delayed, '离线会话改名'));
  assert.equal((await state()).sessionId, current);

  const cursor = readdirSync(profiles).map(name => resolve(profiles, name, 'active.json')).filter(existsSync)
    .map(path => JSON.parse(readFileSync(path, 'utf8')) as { sessionId: string; sessions: Array<{ id: string; title?: string }> })
    .find(index => index.sessionId === current);
  assert.ok(cursor);
  assert.ok(cursor.sessions.some(session => session.id === delayed));
  assert.ok(cursor.sessions.every(session => !('title' in session)));
  await restart();
  await check('the unopened session title is durable', displayed(delayed, '离线会话改名'), 60_000);
  await click(row(delayed));
  await check('the heading and list show the same native title',
    `q('#prompt:enabled') && root && ${heading('离线会话改名')} && ${displayed(delayed, '离线会话改名')}`);
  for (const prompt of Object.values(titleScenarios).filter(text => text !== titleScenarios.generated))
    assert.equal(titleRequests.filter(text => text === prompt).length, 1);
}
