// Manual offline host check: node this-file <path-to-playwright-core>.
// Uses a temporary generated extension, loopback HTTP/WebSocket fixtures and an
// isolated Chromium context. No native host registration or real account access.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const {
  prepareChromeExtension,
} = require('../../../plugins/chrome-extensions/chrome-assistant/scripts/prepare.cjs');

async function main() {
  const playwrightPath = process.argv[2];
  if (!playwrightPath)
    throw new Error('Pass an installed playwright-core path; no download is performed.');
  const { chromium } = require(path.resolve(playwrightPath));
  const repoRoot = path.resolve(__dirname, '../../..');
  const fixtureRoot = path.join(repoRoot, 'build/chrome-extension/offline-smoke');
  fs.mkdirSync(fixtureRoot, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(fixtureRoot, 'browser-host-'));
  const imageReader = path.join(fixture, 'chromeExtensionImage.cjs');
  require('esbuild').buildSync({
    entryPoints: [path.join(repoRoot, 'src/main/chrome/chromeExtensionImage.ts')],
    outfile: imageReader,
    bundle: true, platform: 'node', format: 'cjs',
  });
  const { readThreadImage } = require(imageReader);
  const screenshotPath = path.join(fixture, 'Archived browser screenshot.png');
  const imageBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=',
    'base64',
  );
  fs.writeFileSync(screenshotPath, imageBytes);
  const archivedAnswerText = `Archived final answer\n\n![Archived browser screenshot](<${screenshotPath}>)`;
  const outgoingScreenshotId = 'a3488cee-c186-400c-b23c-1dd6719cd582';
  const outgoingScreenshot = '/api/chat/media/outgoing/agent%3Amain%3Ajustdo%3Aone/' + outgoingScreenshotId + '/full';
  const extension = path.join(fixture, 'build/chrome-extension/chrome-extension');
  fs.cpSync(
    path.join(repoRoot, 'plugins/chrome-extensions/chrome-assistant'),
    path.join(fixture, 'plugins/chrome-extensions/chrome-assistant'),
    { recursive: true },
  );
  fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(fixture, 'package.json'));
  fs.cpSync(path.join(repoRoot, 'resources/icons/png'), path.join(fixture, 'resources/icons/png'), {
    recursive: true,
  });
  const requests = [];
  const serverResponses = [];
  const sockets = new Set();
  let running = false;
  let activeTurnId = '';
  let activeNativeRunId = '';
  let startedAt = 0;
  let completedAt;
  let stopRequested = false;
  let historyTurns = [
    {
      id: 'history',
      items: [
        {
          id: 'initial-user',
          type: 'userMessage',
          content: [{ type: 'text', text: 'Existing offline question' }],
        },
        {
          id: 'archived-thinking',
          type: 'reasoning',
          content: ['Archived inspection'],
          status: 'completed',
        },
        {
          id: 'archived-tool',
          type: 'toolCall',
          toolUseId: 'archived-read',
          toolName: 'read',
          input: { path: 'archived.md' },
          output: Array.from({ length: 80 }, (_, index) => `Archived line ${index + 1}`).join('\n'),
          status: 'completed',
        },
        {
          id: 'archived-intermediate',
          type: 'agentMessage',
          text: 'Archived intermediate explanation',
        },
        {
          id: 'archived-compaction',
          type: 'systemMessage',
          status: 'completed',
          rawMessage: {
            role: 'system',
            content: '',
            __openclaw: {
              kind: 'compaction',
              id: 'archived-compaction',
              tokensBefore: 12000,
              tokensAfter: 4000,
              summary: 'Preserved offline decisions',
            },
          },
        },
        {
          id: 'archived-progress',
          type: 'toolCall',
          toolUseId: 'archived-progress',
          toolName: 'progress_card',
          input: {
            plan: [
              { step: 'Inspect files', status: 'completed' },
              { step: 'Check offline results', status: 'in_progress' },
            ],
          },
          output: 'Plan updated',
          status: 'completed',
        },
        {
          id: 'archived-second-thinking',
          type: 'reasoning',
          content: ['Second archived inspection'],
          status: 'completed',
        },
        {
          id: 'archived-second-tool',
          type: 'toolCall',
          toolUseId: 'archived-second-read',
          toolName: 'read',
          input: { path: 'second.md' },
          output: 'Second archived result',
          status: 'completed',
        },
        {
          id: 'archived-final',
          type: 'agentMessage',
          text: archivedAnswerText,
        },
        {
          id: 'cancelled-user',
          type: 'userMessage',
          content: [{ type: 'text', text: 'Retained cancelled input' }],
          pendingInput: { id: 'pending-fixture', state: 'cancelled' },
          display: { timestampMs: Date.parse('2026-11-10T10:30:45.000Z') },
        },
      ],
    },
  ];
  const fixtureDisplay = () => ({ id: 'one', turns: historyTurns.map(({ id, items }) => ({ id, items })) });
  const fixtureActiveTurn = () => activeTurnId ? ({
    id: activeTurnId,
    nativeRunId: activeNativeRunId,
    status: running ? 'inProgress' : 'interrupted',
    executionSettled: !running,
    startedAt,
    ...(completedAt === undefined ? {} : { completedAt }),
  }) : null;
  const fixtureTurn = status => ({
    id: activeTurnId, items: [], itemsView: 'notLoaded', status, error: null,
    startedAt: Math.floor(startedAt / 1000),
    completedAt: completedAt === undefined ? null : Math.floor(completedAt / 1000),
    durationMs: completedAt === undefined ? null : completedAt - startedAt,
  });
  const fixtureThread = (includeBrowser = false) => ({
    id: 'one',
    sessionId: 'one',
    forkedFromId: null,
    parentThreadId: null,
    preview: '',
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: 'legacy',
    modelProvider: 'fixture',
    model: 'fixture/model',
    reasoningEffort: null,
    createdAt: 1,
    updatedAt: 2,
    recencyAt: 2,
    status: running ? { type: 'active', activeFlags: [] } : { type: 'idle' },
    path: null,
    cwd: fixture,
    cliVersion: '0.0.0',
    originator: null,
    source: 'appServer',
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: 'Offline verification',
    turns: [],
    ...(includeBrowser ? { chrome: { display: fixtureDisplay(), activeTurn: fixtureActiveTurn() } } : {}),
  });
  let browser;
  const server = http.createServer((req, res) => {
    const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1);
    if (!relative) {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>Offline protocol fixture</title>');
    }
    const file = path.resolve(extension, relative);
    if (
      !file.startsWith(extension + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    ) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      'Content-Type',
      {
        '.js': 'text/javascript',
        '.html': 'text/html',
        '.css': 'text/css',
        '.svg': 'image/svg+xml',
      }[path.extname(file)] || 'application/octet-stream',
    );
    fs.createReadStream(file).pipe(res);
  });
  const ws = new WebSocketServer({ server });
  ws.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('message', raw => {
      const request = JSON.parse(String(raw));
      if (request.id === undefined) return;
      if (typeof request.method !== 'string') {
        serverResponses.push(request);
        socket.send(JSON.stringify({ method: 'serverRequest/resolved',
          params: { requestId: request.id, threadId: 'one' } }));
        return;
      }
      requests.push(request);
      if (request.method === 'chrome/thread/image') {
        if (request.params.threadId === 'one' && request.params.source === outgoingScreenshot) {
          const dataUrl = 'data:image/png;base64,' + imageBytes.toString('base64');
          socket.send(JSON.stringify({ id: request.id, result: { dataUrl } }));
          return;
        }
        const messages = [{ role: 'assistant', text: archivedAnswerText }];
        void readThreadImage(request.params.source, fixture, messages).then(
          dataUrl => socket.send(JSON.stringify({ id: request.id, result: { dataUrl } })),
          error => socket.send(JSON.stringify({ id: request.id, error: {
            code: -32602, message: error.message,
          } })),
        );
        return;
      }
      let result = {};
      if (request.method === 'initialize')
        result = {
          userAgent: 'OfflineFixture/codex-compatible', codexHome: fixture,
          platformFamily: process.platform === 'win32' ? 'windows' : 'unix',
          platformOs: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform,
        };
      if (request.method === 'thread/list')
        result = {
          data: [fixtureThread()], nextCursor: null, backwardsCursor: null,
        };
      if (request.method === 'thread/resume')
        result = {
          thread: fixtureThread(request.params.chrome?.includeDisplay === true),
          model: 'fixture/model', modelProvider: 'fixture', cwd: fixture, serviceTier: null,
          approvalPolicy: 'on-request', approvalsReviewer: 'user',
          sandbox: { type: 'externalSandbox', networkAccess: 'enabled' },
          permissionMode: 'ask', reasoningEffort: null,
        };
      if (request.method === 'model/list')
        result = {
          data: [{ id: 'fixture/model', model: 'fixture/model', displayName: 'Offline model',
            description: '', hidden: false, isDefault: true, supportedReasoningEfforts: [],
            defaultReasoningEffort: 'default', inputModalities: ['text', 'image'], supportsPersonality: false,
            upgrade: null, upgradeInfo: null, availabilityNux: null, modelSpecialty: null,
            multiAgentVersion: null, additionalSpeedTiers: [], serviceTiers: [],
            defaultServiceTier: null, availableAccessPrograms: null }],
          nextCursor: null,
        };
      if (request.method === 'chrome/composer/options')
        result = {
          modelRef: 'fixture/model',
          permissionMode: 'ask',
        };
      if (request.method === 'chrome/composer/catalog')
        result = {
          commands: [
            { name: 'goal', source: 'native', acceptsArgs: true },
            { name: 'compact', source: 'native', acceptsArgs: false, executeLocal: true },
            { name: 'visualize', source: 'skill', description: 'Create interactive charts' },
            ...Array.from({ length: 16 }, (_, index) => ({
              name: `sample_${index}`, source: 'skill', description: 'A fixture skill with a long single-line description',
            })),
          ],
        };
      if (request.method === 'chrome/thread/compact')
        result = { operationId: request.params.operationId, status: 'pending' };
      if (request.method === 'chrome/thread/compaction/status')
        result = { operationId: request.params.operationId, status: 'completed' };
      if (request.method === 'thread/unsubscribe') result = { status: 'unsubscribed' };
      if (request.method === 'turn/start') {
        running = true;
        activeTurnId = request.params.chrome.clientTurnId;
        activeNativeRunId = randomUUID();
        startedAt = Date.now();
        completedAt = undefined;
        historyTurns.push({
          id: 'current-history',
          items: [
            {
              id: 'current-user',
              type: 'userMessage',
              inputRunId: activeTurnId,
              content: request.params.input,
              rawMessage: { role: 'user', content: request.params.input },
            },
          ],
        });
        result = {
          turn: fixtureTurn('inProgress'),
          chrome: { activeTurn: fixtureActiveTurn() },
        };
      }
      if (request.method === 'turn/interrupt') stopRequested = true;
      socket.send(JSON.stringify({ id: request.id, result }));
      if (request.method === 'turn/start')
        setImmediate(() => {
          if (socket.readyState === 1) socket.send(JSON.stringify({
            method: 'turn/started',
            params: { threadId: 'one', turnId: activeTurnId, turn: fixtureTurn('inProgress') },
          }));
        });
    });
  });
  try {
    prepareChromeExtension({ repoRoot: fixture, outputDir: extension });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const evidenceDirectory = path.join(repoRoot, 'build/chrome-extension/verification');
    fs.mkdirSync(evidenceDirectory, { recursive: true });
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_EXTENSION_CHROMIUM
        ? { executablePath: process.env.CHROME_EXTENSION_CHROMIUM }
        : {}),
    });
    const context = await browser.newContext({
      viewport: { width: 420, height: 860 },
      locale: 'en-US',
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    const auth = await page.evaluate(async () => {
      const { createExtensionRelayAuthClient, parseRelayAuthJson } =
        await import('/modules/relay-auth-v2.js');
      const token = Array.from({ length: 32 }, (_, index) =>
        index.toString(16).padStart(2, '0'),
      ).join('');
      const fields = {
        keyId: 'Yw3NKWbEM2aRElRIu7JbT_',
        instanceId: 'EREREREREREREREREREREQ',
        sessionId: 'IiIiIiIiIiIiIiIiIiIiIg',
        clientNonce: 'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM',
        serverNonce: 'REREREREREREREREREREREREREREREREREREREREREQ',
        issuedAtMs: 1786123456000,
        expiresAtMs: 1786123466000,
        role: 'extension',
        transport: 'websocket',
        method: 'GET',
        resource: '/extension?profile=chrome',
        flow: 'extension',
      };
      const challenge = {
        type: 'auth.challenge',
        v: 2,
        ...fields,
        serverProof: 'ynhaAA_l2HkOGXQ8DvIWfzWwwGjDcV93aumHNe_NM-Q',
      };
      const make = () =>
        createExtensionRelayAuthClient({
          token,
          relayUrl: 'ws://127.0.0.1:18797/extension?profile=chrome',
          clientNonce: fields.clientNonce,
          now: () => fields.issuedAtMs + 1,
        });
      const good = await make();
      const hello = good.start();
      const response = await good.acceptChallenge(challenge);
      if (response.clientProof !== 'Rl8TStMYlPLxJPDYwSe__mtEjgMf1C4TM-ZN6sUipZ4')
        throw new Error('Client vector mismatch');
      await good.acceptOk({
        type: 'auth.ok',
        v: 2,
        sessionId: fields.sessionId,
        acceptProof: '1R5MpHs6qnAdc0_X6vKBwj91tlRoWfNuGXaNfSD7VnI',
      });
      let rejected = 0;
      for (const change of [
        { serverProof: 'A'.repeat(43) },
        { resource: '/other' },
        { expiresAtMs: fields.expiresAtMs + 1 },
        { unexpected: true },
      ]) {
        const bad = await make();
        bad.start();
        try {
          await bad.acceptChallenge({ ...challenge, ...change });
        } catch {
          rejected++;
        }
        try {
          await bad.acceptChallenge(challenge);
          throw new Error('Failed client reused');
        } catch (error) {
          if (!error.message.includes('out of sequence')) throw error;
        }
      }
      return {
        version: hello.v,
        rejected,
        duplicateRejected: parseRelayAuthJson('{"type":"auth.ok","v":2,"v":1}') === null,
      };
    });
    assert.deepEqual(auth, {
      version: 2,
      rejected: 4,
      duplicateRejected: true,
    });
    await page.addInitScript(
      url => {
        globalThis.chrome = {
          windows: { getCurrent: async () => ({ id: 1 }) },
          runtime: {
            sendMessage: async () => ({ ok: true, localAppServerUrl: url, runtimeConfig: { protocolVersion: 4 } }),
            getManifest: () => ({ version: '0.0.0' }),
            openOptionsPage() {},
          },
          tabs: { query: async () => [] },
          permissions: { request: async () => false },
        };
      },
      `${origin.replace('http:', 'ws:')}/app-server?token=${'a'.repeat(64)}`,
    );
    await page.goto(`${origin}/sidepanel.html`);
    await page
      .waitForFunction(() => globalThis.document.querySelector('#session option[value="one"]'))
      .catch(error => {
        assert.deepEqual(errors, [], 'Sidepanel failed during startup');
        throw error;
      });
    const conversationToggle = page.locator('#conversationToggle');
    const archivedConversation = page.locator('#conversationGroups [data-thread-id="one"]');
    await conversationToggle.click();
    await archivedConversation.click();
    const question = page.locator('.message.user p').getByText('Existing offline question', { exact: true });
    await question.waitFor();
    const bubbleLayout = await question.evaluate(paragraph => {
      const bubble = paragraph.closest('.message.user');
      const padding = getComputedStyle(bubble);
      const bubbleRect = bubble.getBoundingClientRect();
      const textRect = paragraph.getBoundingClientRect();
      return {
        extraHeight: bubbleRect.height - textRect.height - parseFloat(padding.paddingTop) -
          parseFloat(padding.paddingBottom),
        width: bubbleRect.width,
        rowWidth: bubble.parentElement.getBoundingClientRect().width,
        decoration: getComputedStyle(paragraph).textDecorationLine,
      };
    });
    assert.ok(Math.abs(bubbleLayout.extraHeight) < 1, 'User bubble preserves extra paragraph spacing');
    assert.ok(bubbleLayout.width < bubbleLayout.rowWidth / 2, 'Short user bubble fills the message row');
    assert.equal(bubbleLayout.decoration, 'none');
    const cancelledRow = page.locator('.user-message').filter({ hasText: 'Retained cancelled input' });
    const sendTime = cancelledRow.locator(':scope > .message.user + time:last-child');
    await sendTime.waitFor();
    assert.equal(await cancelledRow.locator(':scope > *').count(), 2);
    assert.equal(await sendTime.getAttribute('datetime'), '2026-11-10T10:30:45.000Z');
    assert.match(await sendTime.innerText(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const processDetails = page.locator('#processDetails');
    assert.equal(await processDetails.getAttribute('type'), 'button');
    assert.equal(await processDetails.getAttribute('aria-pressed'), 'false');
    assert.equal(await processDetails.getAttribute('aria-label'), 'Expand all process details');
    for (const width of [280, 390, 420]) {
      await page.setViewportSize({ width, height: 860 });
      const geometry = await page.evaluate(() => ({
        width: window.innerWidth,
        bodyWidth: document.body.scrollWidth,
        headerWidth: document.querySelector('header').scrollWidth,
        buttons: ['processDetails', 'refresh', 'settings'].map(id => {
          const rect = document.getElementById(id).getBoundingClientRect();
          return { id, left: rect.left, right: rect.right, width: rect.width };
        }),
      }));
      assert.ok(geometry.bodyWidth <= geometry.width, `Body overflow at ${width}px`);
      assert.ok(geometry.headerWidth <= geometry.width, `Header overflow at ${width}px`);
      for (const button of geometry.buttons) {
        assert.ok(
          button.width >= 24 && button.left >= 0 && button.right <= geometry.width,
          `${button.id} clipped at ${width}px`,
        );
      }
    }
    await page.waitForFunction(() => !document.getElementById('model').disabled);
    await page.setViewportSize({ width: 280, height: 860 });
    await page.locator('#attach').click();
    const goal = page.getByRole('menuitem', { name: '/goal', exact: true });
    await goal.waitFor();
    await page.getByRole('menuitem', { name: '/visualize' }).getByText('Create interactive charts').waitFor();
    const catalogLayout = await page.locator('#composerAddList').evaluate(list => {
      const row = list.querySelector('.composer-catalog-row[aria-label="/goal"]');
      const bounds = list.parentElement.getBoundingClientRect();
      return {
        withinViewport: bounds.left >= 0 && bounds.right <= innerWidth,
        scrollable: list.scrollHeight > list.clientHeight,
        rowHeight: row.getBoundingClientRect().height,
        iconWidth: row.querySelector('svg').getBoundingClientRect().width,
      };
    });
    assert.deepEqual(catalogLayout, { withinViewport: true, scrollable: true, rowHeight: 32, iconWidth: 16 });
    assert.ok(requests.some(request => request.method === 'chrome/composer/catalog' && request.params.threadId === 'one'));
    await goal.click();
    const catalogChip = page.locator('#composerCatalogChip');
    await catalogChip.waitFor();
    assert.match(await catalogChip.innerText(), /\/goal/);
    assert.equal(await page.locator('#prompt').inputValue(), '');
    assert.equal(await page.locator('#send').isDisabled(), true);
    await page.keyboard.press('Backspace');
    await catalogChip.waitFor({ state: 'hidden' });
    await page.fill('#prompt', '/vis');
    await page.getByRole('option', { name: '/visualize' }).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await catalogChip.waitFor();
    assert.match(await catalogChip.innerText(), /\/visualize/);
    assert.equal(await page.locator('#prompt').inputValue(), '');
    await catalogChip.click();
    await page.locator('#attach').click();
    await page.getByRole('menuitem', { name: '/compact', exact: true }).click();
    await page.locator('#composerCompactionStatus[data-status="completed"]').waitFor();
    const compactRequest = requests.find(request => request.method === 'chrome/thread/compact');
    assert.equal(compactRequest?.params.threadId, 'one');
    assert.match(compactRequest.params.operationId, /^[a-f\d-]{36}$/iu);
    assert.ok(requests.some(request => request.method === 'chrome/thread/compaction/status' &&
      request.params.operationId === compactRequest.params.operationId));
    assert.equal(requests.some(request => request.method === 'turn/start'), false);
    assert.equal(await page.locator('#prompt').inputValue(), '');
    await page.setViewportSize({ width: 420, height: 860 });

    const archivedHistory = page.locator('.completed-process');
    const archivedSummary = archivedHistory.locator(':scope > summary');
    const archivedProcessLabel = archivedSummary.locator(':scope > span').first();
    assert.equal(await archivedHistory.evaluate(element => element.open), false);
    assert.equal(await archivedProcessLabel.innerText(), 'Process details');
    assert.equal(await archivedSummary.getAttribute('aria-expanded'), 'false');
    assert.equal(await archivedHistory.locator('.process-summary-group').count(), 0);
    const archivedAnswer = page.getByText('Archived final answer', { exact: true });
    await archivedAnswer.waitFor();
    await page.waitForFunction(
      () => globalThis.document.querySelector('img[alt="Archived browser screenshot"]')?.naturalWidth === 1,
    );
    assert.equal(await archivedAnswer.evaluate(element => getComputedStyle(element).textDecorationLine), 'none');
    assert.equal(await page.locator('.process-tool').count(), 0);
    await processDetails.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'true',
    );
    assert.equal(await processDetails.getAttribute('aria-label'), 'Collapse all process details');
    assert.equal(await archivedHistory.evaluate(element => element.open), true);
    assert.equal(await archivedProcessLabel.innerText(), 'Process details');
    assert.equal(await archivedSummary.getAttribute('aria-expanded'), 'true');
    await archivedHistory.getByText('12,000 → 4,000 tokens', { exact: false }).waitFor();
    const compactionReader = archivedHistory.locator('.chat-divider__details');
    await compactionReader.locator(':scope > summary').click();
    await compactionReader.getByText('Preserved offline decisions', { exact: true }).waitFor();
    const progressReceipt = archivedHistory.locator('.progress-card-receipt');
    assert.match(await progressReceipt.innerText(), /1\/2/);
    assert.match(await progressReceipt.innerText(), /Check offline results/);
    await page.waitForTimeout(250);
    await page.locator('#messages').evaluate(element => {
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: path.join(evidenceDirectory, 'sidepanel-history-expanded.png'),
      fullPage: true,
    });
    assert.equal(await archivedHistory.locator('.process-summary-group[open]').count(), 2);
    const archivedGroup = archivedHistory.locator('.process-summary-group[open]').first();
    const archivedGroupStyles = await archivedGroup.evaluate(element => {
      const summary = getComputedStyle(element.querySelector(':scope > summary'));
      const items = getComputedStyle(element.querySelector('.process-items'));
      return { background: summary.backgroundColor, gap: items.rowGap, rail: items.borderLeftWidth };
    });
    assert.deepEqual(archivedGroupStyles, { background: 'rgba(0, 0, 0, 0)', gap: '3px', rail: '1px' });
    assert.equal(await page.locator('details.process-thinking').count(), 0);
    assert.equal(
      await archivedHistory.getByText('Archived final answer', { exact: true }).count(),
      0,
    );
    await archivedHistory.getByText('Archived inspection', { exact: true }).waitFor();
    const archivedTool = page.locator('.process-tool[data-tool-id="archived-read"]');
    assert.equal(await archivedTool.evaluate(element => element.open), false);
    await archivedTool.locator('summary').waitFor();
    await page.waitForTimeout(250);
    await archivedTool.locator('summary').focus();
    assert.equal(
      await archivedTool.locator('summary').evaluate(element => element === document.activeElement),
      true,
    );
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('.process-tool[data-tool-id="archived-read"]')?.open === true,
    );
    const archivedToolNode = await archivedTool.elementHandle();
    const archivedReader = archivedTool.locator('[data-section="output"] pre');
    await archivedReader.getByText('Archived line 80', { exact: false }).waitFor();
    await page.waitForTimeout(250);
    const archivedScroll = await archivedReader.evaluate(element => {
      element.scrollTop = 120;
      return element.scrollTop;
    });
    assert.ok(archivedScroll > 0);
    await processDetails.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'false',
    );
    await page.waitForTimeout(250);
    assert.equal(
      await archivedToolNode.evaluate(
        element =>
          element === document.querySelector('.process-tool[data-tool-id="archived-read"]'),
      ),
      true,
    );
    assert.equal(await archivedTool.evaluate(element => element.open), true);
    assert.equal(await archivedReader.evaluate(element => element.scrollTop), archivedScroll);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'true',
    );
    await page.waitForTimeout(250);
    assert.equal(await archivedReader.evaluate(element => element.scrollTop), archivedScroll);
    // Changing conversation resets only the bulk mode, never dispatches work.
    await conversationToggle.click();
    await page.locator('#conversationNew').click();
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'false',
    );
    await conversationToggle.click();
    await archivedConversation.click();
    await page.getByText('Existing offline question', { exact: true }).waitFor();
    assert.equal(await processDetails.getAttribute('aria-pressed'), 'false');
    // Outer disclosures are independent. Inner summaries are a single-open
    // accordion in default mode, with Thinking directly visible inside.
    await archivedHistory.locator(':scope > summary').click();
    await page.waitForTimeout(250);
    const archivedSummaries = archivedHistory.locator('.process-summary-group');
    await archivedSummaries.nth(0).locator(':scope > summary').click();
    assert.equal(await archivedSummaries.nth(0).evaluate(element => element.open), true);
    await archivedHistory.getByText('Archived inspection', { exact: true }).waitFor();
    await archivedSummaries.nth(1).locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const summaries = document.querySelectorAll('.completed-process .process-summary-group');
      return summaries.length === 2 && !summaries[0].open && summaries[1].open;
    });
    assert.equal(await archivedHistory.evaluate(element => element.open), true);
    assert.equal(
      requests.filter(
        request => request.method === 'turn/start' || request.method === 'turn/interrupt',
      ).length,
      0,
    );
    historyTurns[0].items = historyTurns[0].items.filter(item => !item.pendingInput);
    for (const socket of sockets)
      socket.send(
        JSON.stringify({
          method: 'chrome/thread/updated',
          params: {
            threadId: 'one',
            display: fixtureDisplay(),
            activeTurn: fixtureActiveTurn(),
          },
        }),
      );
    await page
      .getByText('Retained cancelled input', { exact: true })
      .waitFor({ state: 'detached' });
    await page.fill('#prompt', 'Offline test request');
    await page.locator('#fileInput').setInputFiles([
      { name: 'offline.png', mimeType: 'image/png', buffer: imageBytes },
      { name: 'offline.txt', mimeType: 'text/plain', buffer: Buffer.from('Offline document') },
    ]);
    await page.locator('.attachment-chip').nth(1).waitFor();
    await page.click('#send');
    await page.waitForFunction(
      () => globalThis.document.querySelector('#send')?.getAttribute('aria-label') === 'Stop',
    );
    await page.locator('#messages .message.user img').waitFor();
    assert.equal(await page.locator('#messages .message.user img').count(), 1);
    const ask = (id, method, params) => {
      for (const socket of sockets) socket.send(JSON.stringify({ id, method, params: {
        threadId: 'one', turnId: activeTurnId, itemId: 'approval-item', ...params,
      } }));
    };
    ask('offline-command', 'item/commandExecution/requestApproval', {
      command: 'read report.md', cwd: fixture, reason: 'Inspect the selected report',
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
    });
    await page.locator('#approvals').getByText('read report.md', { exact: true }).waitFor();
    assert.equal(serverResponses.some(response => response.id === 'offline-command'), false);
    assert.match(await page.locator('#approvals').innerText(), /Inspect the selected report/);
    await page.locator('#approvals [data-decision="accept"]').evaluate(button => {
      button.click();
      button.click();
    });
    await page.waitForFunction(() => document.getElementById('approvals')?.classList.contains('hidden'));
    await page.waitForTimeout(50);
    assert.deepEqual(serverResponses.filter(response => response.id === 'offline-command'),
      [{ id: 'offline-command', result: { decision: 'accept' } }]);
    ask('offline-input', 'item/tool/requestUserInput', { isBlocking: true, questions: [
      { id: 'permission', header: 'App permissions', question: 'Allow this App to inspect the selected report?', isOther: false, isSecret: false,
        options: [{ label: 'Allow once', description: 'This request only' },
          { label: 'Always allow this App', description: 'Persist these permissions; manage them in App settings.' },
          { label: 'Deny', description: 'Reject this request' }] },
      { id: 'private', header: 'Private value', question: 'Enter the requested private value', isSecret: true, options: null },
    ] });
    await page.locator('#approvals input[type="password"]').waitFor();
    assert.equal(await page.locator('#approvals button[type="submit"]').isDisabled(), true);
    assert.equal(await page.locator('#approvals input:checked').count(), 0);
    assert.match(await page.locator('#approvals').innerText(), /manage them in App settings/);
    await page.locator('#approvals input[type="radio"]').nth(1).check();
    assert.equal(await page.locator('#approvals button[type="submit"]').isDisabled(), true);
    await page.locator('#approvals input[type="password"]').fill('offline-private-value');
    assert.doesNotMatch(await page.locator('#approvals').innerText(), /offline-private-value/);
    await page.screenshot({ path: path.join(evidenceDirectory, 'sidepanel-approval.png'), fullPage: true });
    await page.locator('#approvals button[type="submit"]').click();
    await page.waitForFunction(() => document.getElementById('approvals')?.classList.contains('hidden'));
    await page.waitForTimeout(50);
    assert.deepEqual(serverResponses.find(response => response.id === 'offline-input'), { id: 'offline-input', result: {
      answers: { permission: { answers: ['Always allow this App'] }, private: { answers: ['offline-private-value'] } },
    } });
    assert.doesNotMatch(await page.locator('#approvals').innerHTML(), /offline-private-value/);
    ask('offline-withdrawn', 'item/commandExecution/requestApproval', { command: 'withdrawn command' });
    const withdrawn = page.locator('#approvals [data-decision="accept"]');
    await withdrawn.waitFor();
    const staleButton = await withdrawn.elementHandle();
    for (const socket of sockets) socket.send(JSON.stringify({ method: 'serverRequest/resolved',
      params: { requestId: 'offline-withdrawn', threadId: 'one' } }));
    await page.waitForFunction(() => document.getElementById('approvals')?.classList.contains('hidden'));
    await staleButton.evaluate(button => button.click());
    await page.waitForTimeout(50);
    assert.equal(serverResponses.some(response => response.id === 'offline-withdrawn'), false);
    const emit = (seq, stream, data) => {
      const frame = {
        method: 'chrome/thread/stream',
        params: {
          threadId: 'one',
          turnId: activeTurnId,
          startedAt,
          kind: 'agent',
          event: {
            runId: activeNativeRunId,
            sessionKey: 'agent:main:justdo:one',
            sessionId: null,
            lifecycleGeneration: null,
            agentId: 'main',
            spawnedBy: null,
            agentSeq: seq,
            frameSeq: seq,
            deliveryEvent: 'agent',
            timestamp: Date.now(),
            stream,
            data,
          },
        },
      };
      for (const socket of sockets) socket.send(JSON.stringify(frame));
    };
    await page.emulateMedia({ reducedMotion: 'reduce' });
    emit(1, 'thinking', { text: 'Offline thinking' });
    await page
      .locator('.process-live-thinking')
      .getByText('Offline thinking', { exact: true })
      .waitFor();
    assert.equal(
      await page
        .locator('.process-live-thinking')
        .evaluate(element => getComputedStyle(element).animationName),
      'message-enter',
    );
    assert.equal(
      await page
        .locator('.process-thinking[data-status="running"] .process-thinking-marker')
        .evaluate(element => getComputedStyle(element).animationName),
      'process-pulse',
    );
    emit(2, 'thinking', { text: 'More offline thinking' });
    await page
      .locator('.process-live-thinking')
      .getByText('More offline thinking', { exact: true })
      .waitFor();
    emit(3, 'assistant', { text: 'Offline streamed answer' });
    await page.getByText('Offline streamed answer', { exact: true }).waitFor();
    assert.equal(await page.locator('.completed-process').count(), 1);
    const currentSummary = page.locator('#messages > .process-summary-group');
    await currentSummary.locator(':scope > summary').click();
    await currentSummary.getByText('More offline thinking', { exact: true }).waitFor();
    assert.equal(await currentSummary.locator('.process-items').evaluate(element => getComputedStyle(element).rowGap), '3px');
    assert.equal(await archivedSummaries.nth(1).evaluate(element => element.open), false);
    emit(4, 'tool', {
      phase: 'start',
      toolCallId: 'inspect-1',
      name: 'read',
      args: { path: 'report.md' },
    });
    emit(5, 'item', {
      kind: 'tool',
      phase: 'update',
      toolCallId: 'inspect-1',
      progressText: 'Reading report sections',
    });
    const currentTool = page.locator('.process-tool[data-tool-id="inspect-1"]');
    await currentTool.waitFor({ state: 'attached' });
    const tool = await currentTool.elementHandle();
    await currentTool.locator(':scope > summary').click();
    await currentTool.locator(':scope > summary').focus();
    emit(6, 'item', {
      kind: 'tool',
      phase: 'update',
      toolCallId: 'inspect-1',
      progressText: 'Reading section 2 of 3',
    });
    await page
      .locator('.process-tool[data-tool-id="inspect-1"] .process-tool-progress')
      .getByText('Reading section 2 of 3', { exact: true })
      .waitFor();
    assert.equal(
      await tool.evaluate(
        element => element === document.querySelector('.process-tool[data-tool-id="inspect-1"]'),
      ),
      true,
    );
    assert.equal(
      await page
        .locator('.process-tool[data-tool-id="inspect-1"] > summary')
        .evaluate(element => element === document.activeElement),
      true,
    );
    emit(7, 'tool', {
      phase: 'update',
      toolCallId: 'inspect-1',
      name: 'read',
      partialResult: Array.from({ length: 80 }, (_, index) => `Report line ${index + 1}`).join(
        '\n',
      ),
    });
    const currentReader = currentTool.locator('[data-section="output"] pre');
    await currentReader.getByText('Report line 80', { exact: false }).waitFor();
    const currentScroll = await currentReader.evaluate(element => {
      element.scrollTop = 96;
      return element.scrollTop;
    });
    assert.ok(currentScroll > 0);
    await currentTool.locator(':scope > summary').focus();
    await processDetails.evaluate(element => element.click());
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'true',
    );
    assert.equal(
      await page
        .locator('.completed-process, .process-summary-group')
        .evaluateAll(elements => elements.every(element => element.open)),
      true,
    );
    assert.equal(await page.locator('details.process-thinking').count(), 0);
    await processDetails.evaluate(element => element.click());
    await page.waitForFunction(
      () => document.getElementById('processDetails')?.getAttribute('aria-pressed') === 'false',
    );
    await page.waitForTimeout(250);
    assert.equal(
      await page
        .locator('.completed-process')
        .first()
        .evaluate(element => element.open),
      false,
    );
    assert.equal(await page.locator('.process-summary-group[open]').count(), 0);
    await page.locator('.process-live-tool').filter({ has: currentTool }).waitFor();
    assert.equal(await currentTool.evaluate(element => element.open), true);
    assert.equal(
      await tool.evaluate(
        element => element === document.querySelector('.process-tool[data-tool-id="inspect-1"]'),
      ),
      true,
    );
    assert.equal(
      await currentTool
        .locator(':scope > summary')
        .evaluate(element => element === document.activeElement),
      true,
    );
    assert.equal(await currentReader.evaluate(element => element.scrollTop), currentScroll);
    assert.equal(requests.filter(request => request.method === 'turn/start').length, 1);
    assert.equal(requests.filter(request => request.method === 'turn/interrupt').length, 0);
    assert.notEqual(
      await page
        .locator('.run-activity-icon')
        .evaluate(element => getComputedStyle(element).animationName),
      'none',
    );
    assert.equal(
      await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
      true,
    );
    assert.equal(
      await page
        .locator('.run-activity-icon')
        .evaluate(element => getComputedStyle(element).animationName),
      'activity-turn',
    );
    assert.equal(
      await page
        .locator('.run-activity-label')
        .evaluate(element => getComputedStyle(element).animationName),
      'activity-shimmer',
    );
    assert.equal(
      await currentTool
        .locator('.process-tool-status.running')
        .evaluate(element => getComputedStyle(element).animationName),
      'process-pulse',
    );
    const iconAdvances = await page.locator('.run-activity-icon').evaluate(async element => {
      const animation = element.getAnimations()[0];
      const before = animation?.currentTime;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (
        animation?.playState === 'running' &&
        typeof before === 'number' &&
        animation.currentTime > before
      );
    });
    assert.equal(iconAdvances, true);
    for (const details of [archivedHistory, currentSummary, currentTool]) {
      assert.equal(
        await details.evaluate(element =>
          getComputedStyle(element, '::details-content')
            .transitionDuration.split(',')
            .some(duration => Number.parseFloat(duration) > 0),
        ),
        true,
      );
    }
    assert.equal(
      await archivedHistory.evaluate(
        element =>
          Number.parseFloat(
            getComputedStyle(element.querySelector('.disclosure-chevron')).transitionDuration,
          ) > 0,
      ),
      true,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(evidenceDirectory, 'sidepanel-active.png'),
      fullPage: true,
    });
    emit(9, 'tool', { phase: 'result', toolCallId: 'inspect-1', result: 'Read 3 sections' });
    const preamble = 'Offline streamed answer';
    const finalText =
      '## Findings\n\nThe offline report is ready.\n\n- Connection checked\n- Process details preserved\n\n```ts\nconst connected = true;\n```';
    emit(10, 'assistant', { text: finalText });
    // The shared core lane is available to standard clients, while the rich
    // side panel must not append a second copy of this same native answer.
    const coreItem = { id: 'standard-final-item', type: 'agentMessage', text: '', phase: 'commentary',
      memoryCitation: null, delivery: null, questions: null };
    for (const socket of sockets) {
      const base = { threadId: 'one', turnId: activeTurnId };
      socket.send(JSON.stringify({ method: 'item/started', params: { ...base, item: coreItem, startedAtMs: Date.now() } }));
      socket.send(JSON.stringify({ method: 'item/agentMessage/delta', params: { ...base, itemId: coreItem.id, delta: finalText } }));
      socket.send(JSON.stringify({ method: 'item/completed', params: { ...base, item: { ...coreItem, text: finalText, phase: 'final_answer' }, completedAtMs: Date.now() } }));
    }
    await page.getByText('The offline report is ready.').waitFor();
    assert.equal(await page.getByText('The offline report is ready.').count(), 1);
    await page.click('#send');
    await page.waitForTimeout(150);
    assert.equal(stopRequested, true);
    assert.equal(await page.locator('#send').getAttribute('aria-label'), 'Stop');
    running = false;
    completedAt = Date.now();
    historyTurns[1].items.push(
      {
        id: 'thinking',
        type: 'reasoning',
        content: ['More offline thinking'],
        status: 'completed',
      },
      {
        id: 'assistant-preview', type: 'agentMessage', text: preamble,
        display: { sourceRunId: activeNativeRunId, phase: 'commentary' },
      },
      {
        id: 'read',
        type: 'toolCall',
        toolUseId: 'inspect-1',
        toolName: 'read',
        input: { path: 'report.md' },
        output: 'Read 3 sections',
        status: 'completed',
      },
      {
        id: 'assistant-final', type: 'agentMessage',
        text: `${preamble}\n\n${finalText}`,
        display: { sourceRunId: activeNativeRunId, stoppedPartial: true, stopReason: 'aborted' },
      },
    );
    for (const socket of sockets)
      socket.send(
        JSON.stringify({
          method: 'turn/completed',
          params: {
            threadId: 'one',
            turnId: activeTurnId,
            turn: fixtureTurn('interrupted'),
          },
        }),
      );
    await page.waitForFunction(
      () => globalThis.document.querySelector('#send')?.getAttribute('aria-label') === 'Send',
    );
    assert.equal(requests.filter(request => request.method === 'turn/start').length, 1);
    assert.equal(requests.filter(request => request.method === 'turn/interrupt').length, 1);
    assert.deepEqual(requests.find(request => request.method === 'turn/interrupt').params,
      { threadId: 'one', turnId: activeTurnId });
    assert.equal(
      requests.find(request => request.method === 'turn/start').params.input[0].text,
      'Offline test request',
    );
    const submitted = requests.find(request => request.method === 'turn/start').params;
    assert.equal(submitted.model, 'fixture/model');
    assert.equal(submitted.chrome.clientTurnId, activeTurnId);
    assert.equal(submitted.chrome.permissionMode, 'ask');
    assert.deepEqual(submitted.input[1], { type: 'image', url: `data:image/png;base64,${imageBytes.toString('base64')}` });
    assert.deepEqual(submitted.chrome.attachments, [{ name: 'offline.txt', mimeType: 'text/plain',
      base64Data: Buffer.from('Offline document').toString('base64') }]);
    assert.notEqual(activeNativeRunId, activeTurnId, 'Native identity must be explicitly bound, not inferred from the logical turn');
    for (const key of ['clientTurnId', 'modelRef', 'permissionMode', 'attachments', 'pageContext'])
      assert.equal(Object.hasOwn(submitted, key), false, `${key} must remain in the browser namespace`);
    assert.ok(requests.some(request => request.method === 'model/list'));
    assert.ok(requests.some(request => request.method === 'thread/resume' &&
      request.params.excludeTurns === true && request.params.chrome.includeDisplay === true));
    for (const method of ['composer/options', 'thread/read', 'thread/image'])
      assert.equal(requests.some(request => request.method === method), false, `Unexpected legacy/implicit subscription method ${method}`);
    assert.deepEqual(errors, []);
    await page.getByText('The offline report is ready.').waitFor();
    await processDetails.click();
    await page.getByText(preamble, { exact: true }).waitFor();
    assert.equal(await page.getByText(preamble, { exact: true }).count(), 1);
    assert.equal(await page.getByText('The offline report is ready.', { exact: true }).count(), 1);
    assert.equal(await page.getByText('Offline test request', { exact: true }).count(), 1);
    assert.equal(await page.locator('#messages .message.user img').count(), 1);
    assert.equal(await page.getByText('Retained cancelled input', { exact: true }).count(), 0);

    // Execution settled before native history added the requested image.
    historyTurns[1].items.push({
      id: 'late-native-screenshot', type: 'agentMessage', text: '', phase: 'final_answer',
      rawMessage: { role: 'assistant', content: [{
        type: 'image', artifactId: outgoingScreenshotId, url: outgoingScreenshot, openUrl: outgoingScreenshot,
        alt: 'Late browser screenshot', mimeType: 'image/png', width: 1, height: 1, sizeBytes: imageBytes.length,
      }] },
    });
    for (const socket of sockets)
      socket.send(JSON.stringify({ method: 'chrome/thread/updated', params: { threadId: 'one', historyChanged: true } }));
    await page.waitForFunction(() => document.querySelector('#messages img[alt="Late browser screenshot"]')?.naturalWidth === 1);
    assert.equal(await page.locator('#messages img[alt="Late browser screenshot"]').count(), 1);
    assert.equal(await page.getByText('The offline report is ready.', { exact: true }).count(), 1);
    assert.equal(await page.locator('#send').getAttribute('aria-label'), 'Send');

    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(evidenceDirectory, 'sidepanel-completed.png'),
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        ok: true,
        browser: browser.version(),
        auth,
        overlay: {
          history: true,
          canonicalProtocolAndBrowserView: true,
          explicitApprovalAndSecretInput: true,
          resolvedApprovalCannotReply: true,
          standardImageAndDocumentExtension: true,
          explicitLogicalNativeBinding: true,
          pendingInputRecoveryAndRemoval: true,
          send: true,
          realLoopbackWebSocket: true,
          streamedThinking: true,
          completedProcessHistory: true,
          processSummaryAccordion: true,
          directlyVisibleThinking: true,
          sharedCompactionAndProgressReceipts: true,
          streamedAnswer: true,
          stop: true,
          stopAckIsNotTerminal: true,
          stoppedCumulativeTextRenderedOnce: true,
          screenshotArrivingAfterSettlement: true,
          toolProgress: true,
          continuousAnimation: true,
          animationPreservedWithReducedMotion: true,
          toolNodeAndFocusPreserved: true,
          processDetailsKeyboardToggle: true,
          processDetailsScopeReset: true,
          processDetailsPreservesRawToolsAndExecution: true,
          narrowHeader: true,
          composerCatalog: true,
          manualCompaction: true,
          screenshots: evidenceDirectory,
        },
        pageErrors: 0,
        nativeHost: 'not exercised',
      }),
    );
  } finally {
    await browser?.close();
    for (const socket of sockets) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(fixture)), path.resolve(fixtureRoot));
    assert.ok(path.basename(fixture).startsWith('browser-host-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
