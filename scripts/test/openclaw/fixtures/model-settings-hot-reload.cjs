const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

async function verifyModelSettingsHotReload({ window, proxyPort, children, assertGatewayOwner, check }) {
  const evaluate = (fn, ...args) => window.webContents.executeJavaScript(
    `(${fn.toString()})(...${JSON.stringify(args)})`,
  );
  const providerId = 'fixture-loopback';
  const modelId = 'fixture-chat';
  const providerIdentity = randomUUID();
  const makeProvider = (baseUrl, models) => ({
    enabled: true,
    identity: providerIdentity,
    displayName: 'Fixture-Loopback',
    baseUrl,
    apiFormat: 'openai',
    apiKey: 'fixture-key',
    models,
  });
  const beforeUrl = `http://127.0.0.1:${proxyPort}/before/v1`;
  const afterUrl = `http://localhost:${proxyPort}/after/v1`;
  const firstModel = { id: modelId, name: 'Original model', enabled: true,
    contextLength: 131072, maxTokens: 4096 };
  const editedModel = { ...firstModel, name: 'Edited model' };

  const initialConfig = await evaluate(() => window.electron.store.get('app_config'));
  assert.equal(initialConfig.proxy?.mode, 'custom');
  assert.equal(initialConfig.proxy?.custom?.port, String(proxyPort));
  assert.deepEqual(initialConfig.providers, {}, 'Start with an empty application model catalog');
  const started = await evaluate(() => window.electron.openclaw.engine.startGateway());
  assert.equal(started.status?.phase, 'running', started.error ?? 'Gateway did not start');
  const settingsReady = () => evaluate(() =>
    !!document.querySelector('button[aria-label="设置"], button[aria-label="Settings"]'));
  const rendererDeadline = Date.now() + 45_000;
  while (Date.now() < rendererDeadline && !(await settingsReady())) await delay(100);
  assert.ok(await settingsReady(), 'Renderer must finish loading the settings entry point');
  assert.equal(children.length, 1, 'The isolated application owns exactly one Gateway child');
  const gateway = children[0];
  await assertGatewayOwner(gateway.pid);

  await evaluate(() => {
    const { engine } = window.electron.openclaw;
    const interruptions = [];
    const dispose = engine.onProgress(status => {
      if (status.phase !== 'running' || status.restarting) interruptions.push(status.phase);
    });
    window.modelSettingsLifecycle = { interruptions, dispose };
  });
  const verifyCatalog = async expected => {
    const result = await evaluate(async provider => {
      const { engine, models } = window.electron.openclaw;
      const catalog = await models.list({ agentId: 'main' });
      return {
        success: catalog.success,
        error: catalog.error,
        entries: catalog.models.filter(model => model.provider === provider)
          .map(({ id, name }) => ({ id, name })),
        status: (await engine.getStatus()).status,
        interruptions: window.modelSettingsLifecycle?.interruptions,
      };
    }, providerId);
    assert.deepEqual(children.map(child => child.pid), [gateway.pid],
      'Model settings must not replace the Gateway child');
    assert.equal(gateway.exitCode, null, 'The original Gateway must remain alive');
    assert.equal(gateway.signalCode, null, 'The original Gateway must not be stopped');
    assert.deepEqual(result.interruptions, [], 'Gateway must not enter a restart or stopped phase');
    assert.equal(result.status?.phase, 'running');
    assert.notEqual(result.status?.restarting, true);
    assert.equal(result.success, true, result.error);
    assert.deepEqual(result.entries, expected);
  };

  const save = async (step, provider, expected) => {
    const applied = await evaluate((id, settings) =>
      window.electron.store.patchAppConfig({ providers: { [id]: settings } }), providerId, provider);
    assert.equal(applied.providers[providerId].baseUrl, provider.baseUrl);
    assert.deepEqual(applied.providers[providerId].models, provider.models);
    await verifyCatalog(expected);
    check(step, { gatewayPid: gateway.pid });
  };

  try {
    await verifyCatalog([]);
    await save('add-first-loopback-model', makeProvider(beforeUrl, [firstModel]),
      [{ id: modelId, name: firstModel.name }]);
    await save('edit-loopback-model', makeProvider(afterUrl, [editedModel]),
      [{ id: modelId, name: editedModel.name }]);
    await save('delete-last-loopback-model', makeProvider(afterUrl, []), []);

    // A restart requested by Main after a successful save can run asynchronously.
    await delay(3_000);
    await verifyCatalog([]);
    await assertGatewayOwner(gateway.pid);
    check('same-gateway-after-model-saves', { gatewayPid: gateway.pid });
    return { gatewayPid: gateway.pid, gatewayStarts: children.length };
  } finally {
    await evaluate(() => {
      window.modelSettingsLifecycle?.dispose();
      delete window.modelSettingsLifecycle;
    }).catch(() => {}); // Closing the test window must not mask the original failure.
  }
}

module.exports = { verifyModelSettingsHotReload };
