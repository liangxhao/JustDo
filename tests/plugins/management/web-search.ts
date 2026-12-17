import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { dataPaths } from '../../../src/main/storage/data-paths.js';
import { loadWebSearchSettings } from '../../../src/main/plugins/web-search/settings.js';
import type { WebSearchSettings } from '../../../src/shared/plugins/web-search.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  directory: string;
  verifyMasterSwitch(configured: WebSearchSettings): Promise<void>;
}

export async function verifyWebSearchSettings({ run, click, check, directory, verifyMasterSwitch }: Controls) {
  const select = '#web-search-provider';
  const fetchSelect = '#web-fetch-provider';
  const endpoint = '#web-search-provider-endpoint';
  const key = '#web-search-provider-key';
  const save = '#save-web-search-settings';
  const address = 'http://127.0.0.1:9/search/';
  const replacement = 'http://127.0.0.1:9/other-search';
  const fixtureKey = 'test-web-search-fixture-secret';
  const session = await run<string>('(await window.harness.state()).sessionId');
  const setProvider = (field: string, value: string) => run(`(() => {
    const provider = q('${field}');
    provider.value = ${JSON.stringify(value)};
    provider.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  await check('new settings offer anonymous local fetch and leave search off', `
    q('${fetchSelect}:enabled')?.value === 'direct' &&
    q('${fetchSelect}').selectedOptions[0].textContent === '本机直接获取' &&
    !q('${fetchSelect}-endpoint, ${fetchSelect}-key') && q('${select}')?.value === 'off' &&
    (await window.harness.state()).registeredTools?.includes('web_fetch') &&
    !(await window.harness.state()).registeredTools?.includes('web_search')`);

  await setProvider(select, 'service');
  await check('search requires an explicit endpoint', `q('${endpoint}:enabled') && q('${save}:disabled')`);
  await run(`input('${endpoint}', ${JSON.stringify(address)})`);
  await run(`input('${key}', ${JSON.stringify(fixtureKey)})`);
  await click(save + ':enabled');
  await check('saving web search keeps local fetch in the restored session', `
    q('${endpoint}:enabled')?.value === ${JSON.stringify(address)} && q('${key}:enabled')?.value === '' &&
    q('${save}:disabled') && (await window.harness.webSearchSettings()).hasSearchApiKey &&
    (await window.harness.state()).sessionId === ${JSON.stringify(session)} &&
    (await window.harness.state()).registeredTools?.includes('web_search') &&
    (await window.harness.state()).registeredTools?.includes('web_fetch') && q('${fetchSelect}')?.value === 'direct'`, 60_000);
  const view = await run<WebSearchSettings>('window.harness.webSearchSettings()');
  assert.equal(view.searchEndpoint, address);
  assert.equal(view.fetchMode, 'direct');
  assert.equal(view.hasFetchApiKey, false);
  assert.ok(!JSON.stringify(view).includes(fixtureKey));
  const config = join(dataPaths(directory).settings, 'web-search.json');
  const stored = await readFile(config, 'utf8');
  assert.ok(!stored.includes(fixtureKey));
  assert.ok(JSON.parse(stored).encryptedSearchApiKey);

  await verifyMasterSwitch(view);
  await check('web settings retain their independent provider selections after re-enabling', `
    q('${select}:enabled')?.value === 'service' && q('${endpoint}')?.value === ${JSON.stringify(address)} &&
    q('${key}')?.value === '' && q('${fetchSelect}')?.value === 'direct' && q('${save}:disabled')`);
  const restored = await loadWebSearchSettings(dataPaths(directory).settings);
  assert.deepEqual(restored.current(), view);
  assert.deepEqual(restored.launch().search, { endpoint: address, apiKey: fixtureKey });

  await run(`input('${endpoint}', ${JSON.stringify(replacement)})`);
  await click(save + ':enabled');
  await check('changing the endpoint clears the previous credential', `
    q('${endpoint}:enabled')?.value === ${JSON.stringify(replacement)} && q('${save}:disabled') &&
    (await window.harness.webSearchSettings()).searchEndpoint === ${JSON.stringify(replacement)} &&
    !(await window.harness.webSearchSettings()).hasSearchApiKey &&
    (await window.harness.state()).registeredTools?.includes('web_search')`, 60_000);
  assert.equal(JSON.parse(await readFile(config, 'utf8')).encryptedSearchApiKey, undefined);

  await setProvider(select, 'off');
  await click(save + ':enabled');
  await check('turning web search off withdraws it from the restored session', `
    q('${select}:enabled')?.value === 'off' && q('${save}:disabled') &&
    (await window.harness.webSearchSettings()).searchEndpoint === '' &&
    (await window.harness.state()).sessionId === ${JSON.stringify(session)} &&
    (await window.harness.state()).registeredTools?.includes('ask_user_question') &&
    (await window.harness.state()).registeredTools?.includes('web_fetch') &&
    !(await window.harness.state()).registeredTools?.includes('web_search')`, 60_000);

  await setProvider(fetchSelect, 'off');
  await click(save + ':enabled');
  await check('turning local fetch off withdraws the tool after reconnecting', `
    q('${save}:disabled') && q('${fetchSelect}:enabled')?.value === 'off' &&
    (await window.harness.webSearchSettings()).fetchMode === 'off' &&
    (await window.harness.state()).sessionId === ${JSON.stringify(session)} &&
    (await window.harness.state()).registeredTools?.includes('ask_user_question') &&
    !(await window.harness.state()).registeredTools?.includes('web_fetch')`, 60_000);
  assert.equal((await loadWebSearchSettings(dataPaths(directory).settings)).current().fetchMode, 'off');

  await setProvider(fetchSelect, 'direct');
  await click(save + ':enabled');
  await check('local fetch can be restored without a service or an API key', `
    q('${save}:disabled') && q('${fetchSelect}:enabled')?.value === 'direct' &&
    (await window.harness.webSearchSettings()).fetchEndpoint === '' &&
    !(await window.harness.webSearchSettings()).hasFetchApiKey &&
    (await window.harness.state()).registeredTools?.includes('web_fetch')`, 60_000);

  const legacyRoot = await mkdtemp(join(directory, 'legacy-web-settings-'));
  const legacyFile = join(legacyRoot, 'web-search.json');
  const legacy = await loadWebSearchSettings(legacyRoot);
  await legacy.save({ searchEndpoint: '', fetchEndpoint: address, fetchMode: 'service', fetchApiKey: fixtureKey });
  const legacyService = JSON.parse(await readFile(legacyFile, 'utf8'));
  delete legacyService.fetchMode;
  await writeFile(legacyFile, JSON.stringify(legacyService));
  const restoredService = await loadWebSearchSettings(legacyRoot);
  assert.equal(restoredService.current().fetchMode, 'service');
  const savedFetch = { kind: 'service', endpoint: address, apiKey: fixtureKey };
  assert.deepEqual(restoredService.launch().fetch, savedFetch);
  await restoredService.save({ searchEndpoint: replacement, fetchEndpoint: address, fetchMode: 'service' });
  assert.deepEqual((await loadWebSearchSettings(legacyRoot)).launch().fetch, savedFetch);

  await restoredService.save({ type: 'setEnabled', enabled: false });
  const unexpectedReconfigure = () => assert.fail('Only a change to live web providers should reconfigure the host');
  await restoredService.save({ searchEndpoint: address, fetchEndpoint: address, fetchMode: 'service' }, unexpectedReconfigure);
  await restoredService.save({ type: 'setEnabled', enabled: false }, unexpectedReconfigure);
  assert.deepEqual(restoredService.launch(), {});
  assert.equal((await loadWebSearchSettings(legacyRoot)).current().searchEndpoint, address);
  await restoredService.save({ type: 'setEnabled', enabled: true }, async write => {
    assert.deepEqual(restoredService.launch(), {});
    await write();
    assert.deepEqual(restoredService.launch().fetch, savedFetch);
  });
  await restoredService.save({ type: 'setEnabled', enabled: true }, unexpectedReconfigure);

  await writeFile(legacyFile, JSON.stringify({ searchEndpoint: '', fetchEndpoint: '' }));
  const restoredOff = await loadWebSearchSettings(legacyRoot);
  assert.equal(restoredOff.current().fetchMode, 'off');
  assert.equal(restoredOff.launch().fetch, undefined);
}
