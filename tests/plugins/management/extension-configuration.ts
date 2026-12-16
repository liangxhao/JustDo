import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { dataPaths } from '../../../src/main/storage/data-paths.js';
import type { ExtensionInfo } from '../../../src/shared/protocol.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  directory: string;
}

export async function verifyExtensionConfiguration({ run, click, check, send, reply, restart, directory }: Controls) {
  const folder = resolve(dataPaths(directory).plugins, 'plugin-package');
  mkdirSync(folder, { recursive: true });
  const name = 'configuration-fixture';
  const secret = 'not-for-the-renderer';
  writeFileSync(resolve(folder, 'package.json'), JSON.stringify({
    name, version: '1.0.0', main: './index.mjs',
    configSchema: { type: 'object', properties: {
      label: { type: 'string', default: 'fixture' },
      limit: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
      format: { type: 'string', enum: ['full', 'short'], default: 'full' },
      token: { type: 'string', default: secret },
      privateOption: { type: 'string', default: secret },
    } },
    uiHints: {
      label: { configurable: true, label: 'Label' },
      limit: { configurable: true, label: 'Limit' },
      format: { configurable: true, label: 'Format' },
      token: { configurable: true, sensitive: true },
    },
  }));
  writeFileSync(resolve(folder, 'index.mjs'), [
    "import { defineTool } from '@deepseek-ai/dsh-tools';",
    "export const name = 'configuration-fixture'; export const inject = ['tools'];",
    "export function apply(ctx, config = {}) { ctx.tools.register(defineTool({",
    "name: 'local_plugin_configuration', description: 'Report fixture settings', parameters: {},",
    "output: {schema: {type:'string'}, render: (_, text) => [{type:'text', text}]},",
    "execute() { return [config.label, config.limit, config.format].join('|'); },",
    '})); }',
  ].join('\n'));

  const installed = async () => (await run<ExtensionInfo[]>('window.harness.extensions()')).find(item => item.name === name);
  const listMatches = (condition: string) => `(await window.harness.extensions()).some(item => item.name === ${JSON.stringify(name)} && (${condition}))`;
  const exposed = "item.configurationFields?.map(field => field.path).sort().join(',') === 'format,label,limit'";
  const toolOff = "!(await window.harness.state()).registeredTools?.includes('local_plugin_configuration')";
  await click('#import-plugin:enabled');
  await click('#import-plugin-dir:enabled');
  await check('configuration is discovered in an imported directory', `${listMatches(`item.enabled && ${exposed}`)} &&
    (await window.harness.state()).registeredTools?.includes('local_plugin_configuration')`, 60_000);
  const initial = await installed();
  assert.ok(initial?.configurationRevision);
  assert.equal(initial.configurationFields?.find(field => field.path === 'limit')?.defaultValue, 2);
  assert.ok(!JSON.stringify(initial).includes(secret));
  const card = `[data-extension-id=${JSON.stringify(initial.id)}]`;
  const gear = card + ' .plugin-configure:enabled';
  await click(card + ' .plugin-hub-card-opener');
  await check('installed card and settings remain separate', `q('.plugin-hub-detail[open] h2')?.textContent === ${JSON.stringify(name)} && !q('.extension-configuration[open]')`);
  await click('.plugin-hub-detail[open] header button');
  await click(card + ' [role=switch][aria-checked=true]:enabled');
  await check('disabled extensions retain their declared settings', `q(${JSON.stringify(gear)})?.checkVisibility() &&
    ${listMatches(`!item.enabled && ${exposed}`)} && ${toolOff}`, 60_000);
  const disabled = await installed();
  assert.ok(disabled?.configurationRevision);

  const configure = (path: string, value: unknown) => run(`window.harness.install(${JSON.stringify({
    type: 'configure', id: disabled.id, revision: disabled.configurationRevision, changes: [{ path, value }],
  })})`);
  await assert.rejects(configure('token', 'not-an-editable-field'));
  await assert.rejects(configure('limit', 999));
  await run(`q(${JSON.stringify(gear)}).focus()`);
  await click(gear);
  await check('the gear opens fields derived from the manifest', `q('.extension-configuration[open] [data-configuration-path=label]') &&
    q('.extension-configuration[open] [data-configuration-path=limit]')?.type === 'number' &&
    q('select[data-configuration-path=format]') && !q('[data-configuration-path=token],[data-configuration-path=privateOption]')`);
  await click('.extension-configuration[open] header button');
  await check('closing imported settings returns focus to its gear', `document.activeElement === q(${JSON.stringify(gear)})`);
  await click(gear);
  await run("input('[data-configuration-path=label]', 'saved-from-gear')");
  await run("input('[data-configuration-path=limit]', '999')");
  await check('invalid settings highlight the field before saving', `
    q('[data-configuration-path=limit][aria-invalid=true]') && q('.extension-configuration-field [role=alert]')?.textContent.includes('≤ 10') &&
    q('.save-extension-configuration:disabled')`);
  await run("input('[data-configuration-path=limit]', '4')");
  await run(`(() => { const selector = q('[data-configuration-path=format]'); selector.value = '1';
    selector.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await click('.save-extension-configuration:enabled');
  await check('saving settings leaves the plugin disabled', `!q('.extension-configuration[open]') &&
    ${listMatches("!item.enabled && item.configurationFields.some(field => field.value === 'saved-from-gear')")} && ${toolOff}`, 60_000);
  await assert.rejects(configure('label', 'stale value'));

  await restart();
  await click('#nav-plugins');
  await check('imported settings survive restart', `q(${JSON.stringify(gear)})?.checkVisibility() &&
    ${listMatches("!item.enabled && item.configurationFields.some(field => field.path === 'limit' && field.value === 4)")}`, 60_000);
  await click(card + ' [role=switch][aria-checked=false]:enabled');
  await check('enabling the extension loads it with its saved settings', `q(${JSON.stringify(card + ' [role=switch][aria-checked=true]:enabled')}) &&
    (await window.harness.state()).registeredTools?.includes('local_plugin_configuration')`, 60_000);
  await click('#nav-home');
  await click('#new-session:enabled');
  await check('a fresh conversation can call the configured extension', "q('#prompt:enabled') && !root");
  await send('browser-test ' + JSON.stringify({ name: 'local_plugin_configuration', args: {} }));
  assert.equal(await reply(1), '已收到工具结果');
  assert.ok(await run("(await window.harness.state()).messages.some(row => row.toolName === 'local_plugin_configuration' && !row.isError && row.text === 'saved-from-gear|4|short')"));
}
