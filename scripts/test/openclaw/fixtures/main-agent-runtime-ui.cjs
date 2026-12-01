const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const uiTimeoutMs = 45_000;
const replyTimeoutMs = 150_000;
const settingsTimeoutMs = 420_000;
const mainRuntimeTurns = {
  openClawFirst: 'fixture-main-openclaw',
  openClawFollowUp: 'fixture-main-openclaw-follow-up',
  openCodeFirst: 'fixture-main-opencode',
  openCodeFollowUp: 'fixture-main-opencode-follow-up',
  openCodeAfterRestart: 'fixture-main-opencode-after-restart',
};
const mainRuntimeReply = (prompt) => `${prompt}-reply`;

function interactWithControl({ selector, label, match, action, value }) {
  const normalize = (text) => text?.trim().replace(/\s+/g, ' ');
  const visible = (element) => element.getClientRects().length > 0
    && getComputedStyle(element).visibility === 'visible';
  const matches = (element) => {
    if (label === undefined) return true;
    switch (match) {
      case 'aria':
        return element.getAttribute('aria-label') === label;
      case 'title':
        return element.getAttribute('title') === label;
      case 'field':
        return normalize(element.closest('label')?.textContent)?.startsWith(label);
      case 'span':
        return Array.from(element.querySelectorAll('span'))
          .some((span) => visible(span) && normalize(span.innerText) === label);
      default:
        return normalize(element.innerText) === label;
    }
  };
  for (const element of document.querySelectorAll(selector)) {
    const target = action === 'toggle' ? element.closest('label') : element;
    if (!target || !visible(target) || !matches(element)) continue;
    if (action === 'read') return normalize(target.innerText);
    const disabled = Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true');
    if (action === 'state') return { disabled, value: element.value };
    if (disabled) continue;
    if (action === 'select') {
      const option = Array.from(element.options).find((item) => item.value === value && !item.disabled);
      if (!option) return false;
      element.focus();
      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (action === 'type') {
      element.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, value);
      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        data: value,
        inputType: 'insertText',
      }));
      return true;
    }
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = target.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (hit && target.contains(hit)) {
      target.click();
      return true;
    }
  }
  return false;
}

async function waitFor(label, read, timeoutMs = uiTimeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) return result;
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

async function runMainAgentRuntimeUi({ window, context, check }) {
  const { phase = 'initial', runtimeId, externalSessionId } = context.mainAgentRuntime;
  const evaluate = (fn, ...args) => window.webContents.executeJavaScript(
    '(' + fn.toString() + ')(' + args.map((arg) => JSON.stringify(arg)).join(',') + ')',
  );
  const labels = await evaluate(async (keys) => {
    const { i18nService } = await import('/services/i18n.ts');
    return Object.fromEntries(keys.map((key) => [key, i18nService.t(key)]));
  }, [
    'settings', 'back', 'integrationsTab', 'integrationAgentDelegationTab',
    'externalAgentsEnabledState', 'externalAgentsPermissionFullAccess', 'confirm',
    'save', 'settingsSaved', 'agentManager', 'agentMainLabel', 'agentExecutionRuntime', 'model', 'newChat',
    'coworkSendMessage', 'permissionModeTitle', 'permissionModeAsk', 'permissionModeFull',
    'permissionModeFullConfirmAction', 'agentExecutionRuntimeNotVerified',
  ]);
  const control = (options) => evaluate(interactWithControl, options);
  const click = (selector, label, match = 'text') => waitFor(
    label || selector, () => control({ selector, label, match, action: 'click' }),
  );
  const sendButton = {
    selector: 'button',
    label: labels.coworkSendMessage,
    match: 'aria',
  };
  const permissionButton = { selector: 'button', label: labels.permissionModeTitle, match: 'aria' };
  const openSettings = () => click('button', labels.settings, 'aria');
  const closeSettings = async () => {
    await click('button', labels.back, 'aria');
    await waitFor('the settings view to close', () => evaluate(() => !document.querySelector('#settings-page-title')));
  };
  const saveSettings = async () => {
    const selector = 'form button[type="submit"]';
    await click(selector, labels.save);
    await waitFor(labels.settingsSaved, () => control({
      selector,
      label: labels.settingsSaved,
      action: 'read',
    }), settingsTimeoutMs);
    await waitFor('OpenClaw Gateway running after saving settings', async () => {
      const { status } = await evaluate(() => window.electron.openclaw.engine.getStatus());
      return status?.phase === 'running';
    }, settingsTimeoutMs);
  };
  const hasApplicationModel = () => evaluate(async () => {
    const { hasConfig } = await window.electron.checkApiConfig();
    return hasConfig;
  });
  const listSessions = async () => {
    const result = await evaluate(() => window.electron.cowork.listSessions('main'));
    assert.equal(result.success, true, 'Could not list main assistant conversations');
    return result.sessions;
  };
  const getSession = async (id) => {
    const result = await evaluate((sessionId) => window.electron.cowork.getSession(sessionId), id);
    assert.equal(result.success, true, 'Could not read the persisted conversation');
    return result.session;
  };
  const inspectSession = async (id, expectedRuntime) => {
    const session = await getSession(id);
    assert.equal(session.id, id);
    assert.equal(session.agentId, 'main');
    assert.equal(session.executionSelection?.runtimeId ?? 'openclaw', expectedRuntime);
    if (expectedRuntime !== 'openclaw') assert.equal(session.permissionMode, 'full');
    return session;
  };
  const waitForCompletedTurns = (id, count) => waitFor(`${count} completed turns for ${id}`, async () => {
    const result = await evaluate((sessionId) => window.electron.cowork.listSessionRuns(sessionId), id);
    assert.equal(result.success, true, 'Could not read execution receipts');
    const completed = result.timings.filter(turn => turn.state === 'completed' && turn.rootRunId &&
      turn.executionTiming && turn.sessionId === id);
    return new Set(completed.map(turn => turn.rootRunId)).size === count;
  }, replyTimeoutMs);
  const openSession = (id) => waitFor('main conversation ' + id + ' in the sidebar', async () => {
    const session = (await listSessions()).find((item) => item.id === id);
    return session && await control({
      selector: '[role="button"][aria-label]',
      label: session.title,
      match: 'aria',
      action: 'click',
    });
  });
  const replyCount = (marker) => evaluate((text) => {
    let count = 0;
    for (const chat of document.querySelectorAll('justdo-chat')) {
      if (!chat.getClientRects().length || !chat.shadowRoot) continue;
      const walker = document.createTreeWalker(chat.shadowRoot, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent?.getClientRects().length && getComputedStyle(parent).visibility === 'visible') {
          count += node.textContent.split(text).length - 1;
        }
      }
    }
    return count;
  }, marker);
  const sendAndRead = async (prompt) => {
    const reply = mainRuntimeReply(prompt);
    const previousReplies = await replyCount(reply);
    await waitFor('the main conversation composer', () => control({
      selector: 'textarea',
      action: 'type',
      value: prompt,
    }));
    await click(sendButton.selector, sendButton.label, sendButton.match);
    await waitFor('a new visible reply to ' + prompt, async () => (await replyCount(reply)) > previousReplies,
      replyTimeoutMs);
    await waitFor('the composer to be available after ' + prompt, () => control({
      ...sendButton,
      action: 'state',
    }), replyTimeoutMs);
  };
  const sendInNewSession = async (prompt) => {
    const previousIds = new Set((await listSessions()).map(({ id }) => id));
    await sendAndRead(prompt);
    return waitFor('the conversation to be saved for ' + prompt, async () => {
      const addedSessions = (await listSessions()).filter(({ id }) => !previousIds.has(id));
      assert.ok(addedSessions.length <= 1, 'One send created multiple main conversations');
      return addedSessions[0]?.id;
    });
  };
  const useFullConversationPermission = async () => {
    const selected = await waitFor(labels.permissionModeTitle, () => control({
      ...permissionButton, action: 'read',
    }));
    if (selected === labels.permissionModeFull) return;
    await click(permissionButton.selector, permissionButton.label, permissionButton.match);
    await click('button[role="option"]', labels.permissionModeFull, 'span');
    await click('[role="listbox"] button', labels.permissionModeFullConfirmAction);
    await waitFor(labels.permissionModeFull, async () => (
      (await control({ ...permissionButton, action: 'read' })) === labels.permissionModeFull
    ));
  };
  const checkExternalConversationPermission = async (sessionId) => {
    await click(permissionButton.selector, permissionButton.label, permissionButton.match);
    await click('button[role="option"]', labels.permissionModeAsk, 'span');
    await waitFor('the runtime rejected the unsupported permission', () => control({
      selector: '[role="listbox"] .text-danger', label: labels.agentExecutionRuntimeNotVerified, action: 'read',
    }));
    await inspectSession(sessionId, runtimeId);
    assert.equal(await control({ ...permissionButton, action: 'read' }), labels.permissionModeFull);
    await click(permissionButton.selector, permissionButton.label, permissionButton.match);
    check('main-external-conversation-keeps-full-permission', { sessionId, runtimeId });
  };

  if (phase === 'resume') {
    assert.equal(await hasApplicationModel(), false, 'The disabled application model provider was re-enabled');
    const savedId = externalSessionId;
    assert.ok(savedId, 'Resume the exact conversation reported by the first application launch');
    await inspectSession(savedId, runtimeId);
    await openSession(savedId);
    await waitFor('the restored external reply in the saved conversation',
      () => replyCount(mainRuntimeReply(mainRuntimeTurns.openCodeFirst)));
    const previousIds = (await listSessions()).map(({ id }) => id).sort();
    await sendAndRead(mainRuntimeTurns.openCodeAfterRestart);
    await waitForCompletedTurns(savedId, 3);
    assert.deepEqual((await listSessions()).map(({ id }) => id).sort(), previousIds);
    await inspectSession(savedId, runtimeId);
    check('main-external-after-restart', { sessionId: savedId, runtimeId });
    return { externalSessionId: savedId };
  }

  assert.equal(phase, 'initial');
  assert.equal(await hasApplicationModel(), true, 'The application resolved the fixture provider');
  const openClawId = await sendInNewSession(mainRuntimeTurns.openClawFirst);
  await waitForCompletedTurns(openClawId, 1);
  await inspectSession(openClawId, 'openclaw');
  check('main-openclaw-first-message', { sessionId: openClawId });

  await openSettings();
  await click('button', labels.integrationsTab, 'title');
  await click('button[role="tab"]', labels.integrationAgentDelegationTab);
  const openCodeLabel = 'OpenCode ' + labels.externalAgentsEnabledState;
  await waitFor(openCodeLabel, () => control({
    selector: 'input[type="checkbox"]',
    label: openCodeLabel,
    match: 'aria',
    action: 'toggle',
  }));
  await click('#external-agent-permission-mode');
  await click('#external-agent-permission-mode-listbox [role="option"]',
    labels.externalAgentsPermissionFullAccess, 'title');
  await click('[role="alertdialog"] button', labels.confirm);
  await saveSettings();
  await waitFor('OpenCode enabled with full access', async () => {
    const result = await evaluate(() => window.electron.openclaw.externalAgents.getSettings());
    return result.success && result.settings?.agents?.opencode?.enabled
      && result.settings.permissionMode === 'full-access';
  });
  check('external-agent-settings-via-ui', { runtimeId });

  await click('button', labels.agentManager, 'title');
  await click('.agent-manager-roster button', labels.agentMainLabel, 'span');
  const runtimeSelect = {
    selector: '.agent-profile-field select',
    label: labels.agentExecutionRuntime,
    match: 'field',
  };
  const currentRuntime = await waitFor(labels.agentExecutionRuntime, () => control({
    ...runtimeSelect,
    action: 'state',
  }));
  assert.equal(currentRuntime.value, 'openclaw');
  await waitFor('the enabled OpenCode execution runtime', () => control({
    ...runtimeSelect,
    action: 'select',
    value: runtimeId,
  }));
  await click('.agent-profile-footer button', labels.save);
  await waitFor(labels.settingsSaved, () => control({
    selector: 'p[role="status"]', label: labels.settingsSaved, action: 'read',
  }), replyTimeoutMs);
  await waitFor('the saved main assistant execution runtime', async () => {
    const agents = await evaluate(() => window.electron.agents.list());
    return agents.find((agent) => agent.id === 'main')?.executionSelection?.runtimeId === runtimeId;
  });
  check('main-runtime-selected-via-ui', { runtimeId });
  await closeSettings();

  await openSession(openClawId);
  await waitFor('the original OpenClaw reply in the old conversation',
    () => replyCount(mainRuntimeReply(mainRuntimeTurns.openClawFirst)));
  await sendAndRead(mainRuntimeTurns.openClawFollowUp);
  await waitForCompletedTurns(openClawId, 2);
  await inspectSession(openClawId, 'openclaw');
  check('old-main-conversation-continues-on-openclaw', { sessionId: openClawId });

  assert.equal(await hasApplicationModel(), true, 'Expected the fixture OpenClaw model to be available');
  await openSettings();
  await click('button', labels.model, 'title');
  await click('.model-provider-list button[role="switch"][aria-checked="true"]');
  await saveSettings();
  await waitFor('no available application language model', async () => (await hasApplicationModel()) === false,
    replyTimeoutMs);
  await closeSettings();
  check('application-model-provider-disabled-via-ui');

  await click('button', labels.newChat, 'title');
  await useFullConversationPermission();
  const newId = await sendInNewSession(mainRuntimeTurns.openCodeFirst);
  await waitForCompletedTurns(newId, 1);
  await inspectSession(newId, runtimeId);
  check('main-external-new-conversation', { sessionId: newId, runtimeId });
  await checkExternalConversationPermission(newId);
  const previousIds = (await listSessions()).map(({ id }) => id).sort();
  await sendAndRead(mainRuntimeTurns.openCodeFollowUp);
  await waitForCompletedTurns(newId, 2);
  assert.deepEqual((await listSessions()).map(({ id }) => id).sort(), previousIds);
  await inspectSession(newId, runtimeId);
  check('main-external-follow-up', { sessionId: newId, runtimeId });
  return { openClawSessionId: openClawId, externalSessionId: newId };
}

module.exports = { mainRuntimeReply, mainRuntimeTurns, runMainAgentRuntimeUi };
