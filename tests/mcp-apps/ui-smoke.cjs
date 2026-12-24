'use strict';

// Real Chromium + the locked native sandbox shell + the standard App SDK.
// Uses an isolated profile and an in-memory Gateway facade; never starts the user's Gateway.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, '.agent-tasks/mcp-apps/ui-smoke');
fs.mkdirSync(output, { recursive: true });

if (!process.versions.electron) {
  const esbuild = require('esbuild');
  const options = {
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'chrome140',
    minify: true,
    logLevel: 'silent',
    loader: { '.md': 'text' },
  };
  esbuild.buildSync({
    ...options,
    entryPoints: [path.join(__dirname, 'ui-smoke-host.ts')],
    outfile: path.join(output, 'host.js'),
    alias: { '@shared': path.join(root, 'src/shared'), '@': path.join(root, 'src/renderer') },
  });
  esbuild.buildSync({
    ...options,
    outfile: path.join(output, 'workspace.js'),
    stdin: {
      resolveDir: root,
      contents: `import {installMcpAppFrameMessaging} from './src/renderer/libs/openclaw-chat/components/mcp-app/transport';installMcpAppFrameMessaging();`,
    },
  });
  const app = esbuild.buildSync({
    ...options,
    write: false,
    stdin: {
      resolveDir: root,
      contents: `
    import { App } from '@modelcontextprotocol/ext-apps';
    import { z } from 'zod';
    const app = new App({name:'Fixture',version:'1'}, {}, {autoResize:false});
    const contextChanged = () => { const context = app.getHostContext(); document.body.dataset.theme = context.theme; document.body.dataset.background = context.styles?.variables?.['--color-background-primary']; };
    app.onhostcontextchanged = contextChanged;
    app.onteardown = async () => {
      document.body.dataset.tornDown = 'true';
      const mode = await app.requestDisplayMode({mode:'fullscreen'});
      const link = await app.openLink({url:'https://example.invalid/'});
      document.body.dataset.teardownActions = mode.mode === 'inline' && link.isError === true ? 'blocked' : 'allowed';
      await new Promise(resolve => setTimeout(resolve, 250));
      return {};
    };
    app.ontoolresult = async () => {
      document.body.dataset.resultCount = String(1 + Number(document.body.dataset.resultCount ?? 0));
      try {
        const method = 'ui/read-history-document';
        if (app.getHostCapabilities()?.experimental?.[method]?.version === 1) {
          const { document: saved } = await app.request({ method, params: { mode:'latest' } },
            z.object({ status:z.literal('available'), document:z.object({ revision:z.number() }) }));
          const chunk = await app.request({ method, params: { mode:'latest', offset:0, revision:saved.revision } },
            z.object({ offset:z.literal(0), blob:z.string() }));
          document.body.dataset.seed = atob(chunk.blob) === 'abc' ? 'received' : 'unexpected';
          return;
        }
        const result = await app.callServerTool({name:'echo',arguments:{value:'initial'}});
        document.body.dataset.seed = result.content[0].text === 'echo:initial' ? 'received' : 'unexpected';
      } catch (error) {
        document.body.dataset.seed = String(error);
      }
    };
    document.querySelector('#call').onclick = async () => {
      const result = await app.callServerTool({name:'echo',arguments:{value:'clicked'}});
      document.querySelector('#result').textContent = result.content[0].text;
    };
    window.fixtureSendMessage = async rich => {
      const controller = new AbortController();
      window.fixtureCancelMessage = () => controller.abort();
      const content = [{type:'text',text:'Suggested follow-up'}];
      if (rich) content.push({type:'resource_link',uri:'fixture://attachment',name:'Attachment'});
      delete document.body.dataset.messageResult;
      try {
        const result = await app.sendMessage({role:'user',content}, {signal:controller.signal});
        document.body.dataset.messageResult = result.isError ? 'declined' : 'accepted';
      } catch (error) {
        document.body.dataset.messageResult = controller.signal.aborted ? 'cancelled' : String(error);
      }
    };
    document.querySelector('#message').onclick = () => window.fixtureSendMessage(false);
    window.fixtureSubscribeResource = uri => app.request({ method: 'resources/subscribe', params: { uri } }, z.object({}));
    app.setNotificationHandler('notifications/resources/updated', { params: z.object({ uri: z.string() }) }, async ({ uri }) => {
      document.body.dataset.resourceNotifications = String(1 + Number(document.body.dataset.resourceNotifications ?? 0));
      try {
        const result = await app.readServerResource({ uri });
        document.body.dataset.resourceText = result.contents[0]?.text;
      } catch (error) {
        document.body.dataset.resourceText = String(error);
      }
    });
    await app.connect();
    contextChanged();
    document.body.dataset.initialized = 'true';
  `,
    },
  });
  fs.writeFileSync(
    path.join(output, 'app.html'),
    '<input id="draft" aria-label="Draft"><button id="call">Call tool</button><button id="message">Suggest follow-up</button><output id="result"></output><script type="module">' +
      app.outputFiles[0].text.replaceAll('</script', '<\\/script') +
      '</script>',
  );
  const result = spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    timeout: 180000,
    windowsHide: true,
  });
  if (result.error || result.signal)
    console.error('Electron fixture launch failed:', {
      status: result.status,
      signal: result.signal,
      error: result.error?.message,
    });
  process.exit(result.status ?? 1);
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', path.join(output, 'profile'));
  const servers = [];
  let win;
  const finish = code => {
    win?.destroy();
    for (const server of servers) server.close();
    app.exit(code);
  };
  app
    .whenReady()
    .then(async () => {
      const candidates = [
        path.join(root, 'vendor/openclaw-runtime/current/dist'),
        path.join(root, '.agent-tasks/mcp-apps/native/package/dist'),
      ];
      const dist = candidates.find(
        dir =>
          fs.existsSync(dir) &&
          fs.readdirSync(dir).some(file => /^sandbox-host-.*\.mjs$/.test(file)),
      );
      if (!dist) throw new Error('Build the locked OpenClaw runtime first');
      const moduleFile = fs.readdirSync(dist).find(file => /^sandbox-host-.*\.mjs$/.test(file));
      const native = await import(pathToFileURL(path.join(dist, moduleFile)).href);
      const document = native.n();
      const sandboxPath = native.r();
      const sandbox = http.createServer((_req, res) => {
        res.writeHead(200, document.headers);
        res.end(document.html);
      });
      servers.push(sandbox);
      await new Promise(resolve => sandbox.listen(0, '127.0.0.1', resolve));
      const payload = {
        html: fs.readFileSync(path.join(output, 'app.html'), 'utf8'),
        sandboxPort: sandbox.address().port,
        sandboxUrl: sandboxPath,
      };
      const host = http.createServer((req, res) => {
        if (req.url === '/host.js') {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(fs.readFileSync(path.join(output, 'host.js')));
          return;
        }
        if (req.url === '/workspace.js') {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(fs.readFileSync(path.join(output, 'workspace.js')));
          return;
        }
        if (req.url === '/workspace') {
          res.setHeader('Content-Type', 'text/html');
          res.end(
            '<html class="dark" style="--justdo-background:#123456;--justdo-text-primary:#fafafa"><body><script type="module" src="/workspace.js"></script></body></html>',
          );
          return;
        }
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<html lang="en" class="dark" style="--justdo-background:#123456;--justdo-text-primary:#fafafa"><head><style>body{font:14px system-ui;margin:20px}mcp-app-view{display:block}</style></head><body><script>window.fixturePayload=' +
            JSON.stringify(payload).replaceAll('<', '\\u003c') +
            '</script><script type="module" src="/host.js"></script></body></html>',
        );
      });
      servers.push(host);
      await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
      win = new BrowserWindow({
        show: false,
        width: 1100,
        height: 800,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
      });
      const errors = [];
      win.webContents.on('console-message', event => {
        if (event.level === 'error' || event.level === 'warning') errors.push(event.message);
      });
      const workspace = process.argv.includes('--workspace');
      const readOnlyHistory = process.argv.includes('--history-document');
      const hostUrl = new URL(`http://127.0.0.1:${host.address().port}`);
      if (workspace) hostUrl.searchParams.set('workspace', '1');
      if (readOnlyHistory) hostUrl.searchParams.set('history-document', '1');
      await win.loadURL(hostUrl.href);
      win.webContents.debugger.attach('1.3');
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      const until = async operation => {
        for (let attempt = 0; attempt < 150; attempt++) {
          const value = await operation();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        const state = await win.webContents.executeJavaScript(
          'JSON.stringify({error:window.fixtureView?.error,loading:window.fixtureView?.loading,visibility:document.visibilityState})',
        );
        throw new Error('UI probe timed out: ' + state + ': ' + JSON.stringify(errors));
      };
      await until(() => win.webContents.executeJavaScript('Boolean(window.fixtureReady)'));
      const verifyLoading = async (visible = true) => {
        await until(() =>
          win.webContents.executeJavaScript(`(() => {
            const view = window.fixtureView;
            const status = view.shadowRoot.querySelector('[role="status"]');
            const indicator = status?.querySelector('.app-loading-indicator');
            return view.loading && Boolean(status?.textContent?.trim()) && indicator && (!${visible} || (
              view.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches &&
              indicator.getAnimations().some(animation => animation.playState === 'running')));
          })()`),
        );
      };
      await verifyLoading(!workspace);
      const releaseViewRead = () =>
        until(() => win.webContents.executeJavaScript('window.fixtureReleaseViewRead()'));
      await releaseViewRead();
      await until(() => win.webContents.executeJavaScript('window.fixturePresentationChecked'));
      const startedEarly = await win.webContents.executeJavaScript(
        'Boolean(window.fixtureView.shadowRoot.querySelector("iframe"))',
      );
      if (startedEarly) throw new Error('App started before its presentation was visible');
      await verifyLoading(!workspace);
      await win.webContents.executeJavaScript('window.fixtureSetPresentation(true);true');
      const inner = await until(async () => {
        for (const frame of win.webContents.mainFrame.framesInSubtree) {
          try {
            if (
              await frame.executeJavaScript(
                'Boolean(document.querySelector("#draft") && document.body.dataset.initialized)',
              )
            )
              return frame;
          } catch {}
        }
      });
      if (readOnlyHistory) {
        await until(() => win.webContents.executeJavaScript(`
          !window.fixtureView.loading && window.fixtureCalls.some(call =>
            call.method === 'mcp-app-history.read.fixture' && call.params.offset === 0)`));
        await win.webContents.executeJavaScript(`
          const view = window.fixtureView;
          window.fixtureHistoryFrame = view.shadowRoot.querySelector('iframe');
          view.setPresentationRetention(true);
          window.fixtureSwitchSession(false);
          true;`);
        assert.ok(await win.webContents.executeJavaScript('window.fixtureReleaseHistoryChunk()'));
        await until(() => inner.executeJavaScript('Boolean(document.body.dataset.seed)'));
        assert.match(await inner.executeJavaScript('document.body.dataset.seed'), /superseded/);
        await win.webContents.executeJavaScript(`(async () => {
          window.fixtureSetPresentation(false);
          window.fixtureSwitchSession(true);
          await window.fixtureView.updateComplete;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return true;
        })()`);
        assert.equal(await inner.executeJavaScript('document.body.dataset.resultCount'), '1');
        await win.webContents.executeJavaScript('window.fixtureSetPresentation(true);true');
        try {
          await until(() => inner.executeJavaScript('document.body.dataset.seed === "received"'));
        } catch (error) {
          const state = await inner.executeJavaScript('document.body.dataset.seed');
          throw new Error('History did not resume after navigation: ' + state, { cause: error });
        }
        assert.ok(await win.webContents.executeJavaScript(`
          window.fixtureHistoryFrame === window.fixtureView.shadowRoot.querySelector('iframe')`));
        await win.webContents.executeJavaScript(`(async () => {
          window.fixtureSwitchSession(false);
          window.fixtureSwitchSession(true);
          await window.fixtureView.updateComplete;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return true;
        })()`);
        assert.equal(await inner.executeJavaScript('document.body.dataset.resultCount'), '2');
      }
      await until(() => inner.executeJavaScript('document.body.dataset.seed === "received"'));
      await until(() =>
        win.webContents.executeJavaScript(
          '!window.fixtureView.shadowRoot.querySelector(".app-loading-indicator")',
        ),
      );
      if (readOnlyHistory) {
        const pinnedLayout = await win.webContents.executeJavaScript(`(async () => {
          const view = window.fixtureView;
          const root = view.shadowRoot;
          const frame = root.querySelector('iframe');
          const lock = root.querySelector('header .read-only-icon');
          const inlineNotice = Boolean(lock?.title && lock.getAttribute('aria-label') === lock.title && !lock.textContent.trim());
          view.pinPresentation = () => {};
          view.fillContainer = true;
          await view.updateComplete;
          const gap = root.querySelector('.mount').getBoundingClientRect().top - view.getBoundingClientRect().top;
          const pinnedNotice = Boolean(root.querySelector('.notice'));
          view.returnToMessage();
          await view.updateComplete;
          return {
            inlineNotice, gap, pinnedNotice,
            returnedNotice: Boolean(root.querySelector('header .read-only-icon')?.title),
            sameFrame: frame === root.querySelector('iframe'),
          };
        })()`);
        assert.deepEqual(pinnedLayout, {
          inlineNotice: true, gap: 0, pinnedNotice: false, returnedNotice: true, sameFrame: true,
        });
        const calls = await win.webContents.executeJavaScript('window.fixtureCalls');
        const scope = { viewId: 'mcp-app-fixture', sessionKey: 'agent:a:fixture', sessionId: 'incarnation', agentId: 'a' };
        assert.deepEqual(calls.slice(1), [
          { method: 'mcp-app-history.read.fixture', params: { ...scope, mode: 'latest' } },
          { method: 'mcp-app-history.read.fixture', params: { ...scope, mode: 'latest', offset: 0, revision: 1 } },
          { method: 'mcp-app-history.read.fixture', params: { ...scope, mode: 'latest' } },
          { method: 'mcp-app-history.read.fixture', params: { ...scope, mode: 'latest', offset: 0, revision: 1 } },
        ]);
        console.log('MCP Apps Chromium smoke passed: pinned history resumes in the foreground without tool replay');
        finish(0);
        return;
      }
      await until(() =>
        inner.executeJavaScript(
          'document.body.dataset.theme === "dark" && document.body.dataset.background === "#123456"',
        ),
      );
      await win.webContents.executeJavaScript(
        'window.fixtureView.ownerDocument.documentElement.classList.remove("dark");window.fixtureView.ownerDocument.documentElement.style.setProperty("--justdo-background", "#abcdef");true',
      );
      await until(() =>
        inner.executeJavaScript(
          'document.body.dataset.theme === "light" && document.body.dataset.background === "#abcdef"',
        ),
      );
      if (workspace) {
        await inner.executeJavaScript('window.fixtureSubscribeResource("openclaw-file://fixture")');
        await win.webContents.executeJavaScript(`
          window.fixtureView.parentElement.inert = true;
          window.fixtureNotifyResourceUpdated('openclaw-file://fixture');
          window.fixtureNotifyResourceUpdated('openclaw-file://fixture');
          true;
        `);
        if (await inner.executeJavaScript('Boolean(document.body.dataset.resourceNotifications)'))
          throw new Error('An occluded App received an invalidation before it could read the resource');
        await win.webContents.executeJavaScript('window.fixtureView.parentElement.inert = false;true');
        await until(() => inner.executeJavaScript(
          'document.body.dataset.resourceText === "updated fixture resource" && document.body.dataset.resourceNotifications === "1"',
        ));
      }
      await win.webContents.executeJavaScript(
        'window.postMessage({jsonrpc:"2.0",id:"forged",method:"tools/call",params:{name:"echo"}},location.origin);true',
      );
      await inner.executeJavaScript(
        'document.querySelector("#draft").value="unsaved selection";document.querySelector("#call").click();true',
      );
      await until(() =>
        inner.executeJavaScript('document.querySelector("#result").textContent === "echo:clicked"'),
      );
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector("header button").click();true',
      );
      await until(() => win.webContents.executeJavaScript('window.fixtureView.expanded === true'));
      await win.webContents.executeJavaScript(
        '(async()=>{await window.fixtureView.updateComplete;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return true})()',
      );
      const retained = await inner.executeJavaScript(
        'document.querySelector("#draft").value === "unsaved selection"',
      );
      if (!retained) throw new Error('Expanded App lost its draft');
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector("header button").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,composed:true}));true',
      );
      await until(() => win.webContents.executeJavaScript('!window.fixtureView.expanded'));
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector("header button").click();true',
      );
      await until(() => win.webContents.executeJavaScript('window.fixtureView.expanded === true'));
      fs.writeFileSync(
        path.join(output, 'expanded.png'),
        (await win.webContents.capturePage()).toPNG(),
      );
      const viewReadsBeforeReturn = await win.webContents.executeJavaScript(
        'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
      );
      await win.webContents.executeJavaScript(
        'window.fixtureOriginalFrame=window.fixtureView.shadowRoot.querySelector("iframe");window.fixtureView.shadowRoot.querySelector("header button:last-of-type").click();true',
      );
      await until(() => win.webContents.executeJavaScript('!window.fixtureView.expanded'));
      const returned = await win.webContents.executeJavaScript(
        '!window.fixtureView.closed && window.fixtureView.shadowRoot.querySelector("iframe") === window.fixtureOriginalFrame && window.fixtureOriginalFrame.isConnected',
      );
      if (!returned) throw new Error('Closing the expanded presentation destroyed the inline App');
      if (
        !(await inner.executeJavaScript(
          'document.querySelector("#draft").value === "unsaved selection" && document.body.dataset.tornDown !== "true"',
        ))
      )
        throw new Error('Returning from expansion lost the draft or tore down its App');
      if (
        (await win.webContents.executeJavaScript(
          'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
        )) !== viewReadsBeforeReturn
      )
        throw new Error('Returning from expansion reloaded the native App');
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector("header button").click();true',
      );
      await until(() => win.webContents.executeJavaScript('window.fixtureView.expanded === true'));
      await inner.executeJavaScript('document.querySelector("#message").click();true');
      await until(() =>
        win.webContents.executeJavaScript('Boolean(window.fixtureView.confirmation)'),
      );
      await inner.executeJavaScript('window.fixtureCancelMessage();true');
      await until(() => inner.executeJavaScript('document.body.dataset.messageResult === "cancelled"'));
      await until(() => win.webContents.executeJavaScript('!window.fixtureView.confirmation'));
      await inner.executeJavaScript('void window.fixtureSendMessage(true);true');
      await until(() =>
        win.webContents.executeJavaScript('Boolean(window.fixtureView.confirmation)'),
      );
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector(".confirmation .primary").click();true',
      );
      await until(() => inner.executeJavaScript('document.body.dataset.messageResult === "accepted"'));
      await inner.executeJavaScript('document.querySelector("#message").click();true');
      await until(() =>
        win.webContents.executeJavaScript('Boolean(window.fixtureView.confirmation)'),
      );
      await win.webContents.executeJavaScript(
        'window.fixtureClosing=window.fixtureView.closeApp();true',
      );
      await until(() => inner.executeJavaScript('document.body.dataset.tornDown === "true"'));
      await until(() => inner.executeJavaScript('document.body.dataset.teardownActions === "blocked"'));
      await win.webContents.executeJavaScript('window.fixtureClosing');
      const collapsed = await win.webContents.executeJavaScript(
        '!window.fixtureView.expanded && !window.fixtureView.hasAttribute("expanded") && window.fixtureView.ownerDocument.defaultView.getComputedStyle(window.fixtureView).position !== "fixed"',
      );
      if (!collapsed) throw new Error('Closing an expanded App left a blocking overlay');
      if (await win.webContents.executeJavaScript('Boolean(window.fixtureView.confirmation)'))
        throw new Error('Closing an App retained a pending draft confirmation');
      await win.webContents.executeJavaScript(
        'window.fixtureView.shadowRoot.querySelector("[data-action=reopen]").click();true',
      );
      await verifyLoading();
      await releaseViewRead();
      await until(() =>
        win.webContents.executeJavaScript(
          '!window.fixtureView.closed && !window.fixtureView.loading && !window.fixtureView.error && Boolean(window.fixtureView.shadowRoot.querySelector("iframe"))',
        ),
      );
      const reopened = await until(async () => {
        for (const frame of win.webContents.mainFrame.framesInSubtree) {
          try {
            if (
              await frame.executeJavaScript(
                'document.body.dataset.initialized === "true" && document.body.dataset.seed === "received"',
              )
            )
              return frame;
          } catch {
            /* Await the reopened native sandbox. */
          }
        }
      });
      if (!reopened) throw new Error('Reopening a closed App did not restore its native interface');
      if (
        (await win.webContents.executeJavaScript(
          'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
        )) !==
        viewReadsBeforeReturn + 1
      )
        throw new Error('Reopening must read the native view exactly once');
      await win.webContents.executeJavaScript(
        'window.fixtureOriginalFrame=window.fixtureView.shadowRoot.querySelector("iframe");window.fixtureView.fillContainer=true;true',
      );
      await until(() =>
        win.webContents.executeJavaScript(
          'getComputedStyle(window.fixtureView.shadowRoot.querySelector("header")).display === "none" && window.fixtureView.shadowRoot.querySelector("iframe") === window.fixtureOriginalFrame',
        ),
      );
      const readsBeforeSwitch = await win.webContents.executeJavaScript(
        'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
      );
      await reopened.executeJavaScript(
        'document.querySelector("#draft").value="edited before switching";true',
      );
      await win.webContents.executeJavaScript('window.fixtureSwitchSession(false);true');
      await until(() =>
        win.webContents.executeJavaScript(
          '!window.fixtureView.context.isCurrent() && window.fixtureView.shadowRoot.querySelector("iframe") === window.fixtureOriginalFrame',
        ),
      );
      await win.webContents.executeJavaScript('window.fixtureView.resume();true');
      if (
        (await win.webContents.executeJavaScript(
          'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
        )) !== readsBeforeSwitch
      )
        throw new Error('A background App read its view before its session was ready');
      await win.webContents.executeJavaScript('window.fixtureSwitchSession(true);true');
      await until(() =>
        win.webContents.executeJavaScript(
          '!window.fixtureView.loading && !window.fixtureView.error && Boolean(window.fixtureView.shadowRoot.querySelector("iframe"))',
        ),
      );
      await until(async () => {
        for (const frame of win.webContents.mainFrame.framesInSubtree) {
          try {
            if (
              await frame.executeJavaScript(
                'document.body.dataset.initialized === "true" && document.body.dataset.seed === "received"',
              )
            )
              return true;
          } catch {}
        }
      });
      if (
        (await win.webContents.executeJavaScript(
          'window.fixtureCalls.filter(call => call.method === "mcp.app.view").length',
        )) !== readsBeforeSwitch
      )
        throw new Error(
          'Returning to the App must retain its original iframe without reading the view',
        );
      if (
        !(await reopened.executeJavaScript(
          'document.querySelector("#draft").value === "edited before switching"',
        ))
      )
        throw new Error('Switching sessions lost the editor input');
      await win.webContents.executeJavaScript('window.fixtureView.closeApp();true');
      await until(() =>
        win.webContents.executeJavaScript(
          'window.fixtureView.closed && !window.fixtureView.shadowRoot.querySelector("iframe") && Boolean(window.fixtureView.shadowRoot.querySelector("[data-action=reopen]")) && getComputedStyle(window.fixtureView.shadowRoot.querySelector("header")).display !== "none"',
        ),
      );
      if (!workspace) {
        await win.webContents.executeJavaScript(`
          window.fixtureSetPresentation(false);
          window.fixtureView.shadowRoot.querySelector('[data-action="reopen"]').click();
          true;
        `);
        await releaseViewRead();
        await until(() => win.webContents.executeJavaScript('window.fixturePresentationChecked'));
        const cancelled = await win.webContents.executeJavaScript(`(async () => {
          const view = window.fixtureView;
          await view.closeApp();
          window.fixtureSetPresentation(true);
          await view.updateComplete;
          return view.closed && !view.loading && !view.error && !view.shadowRoot.querySelector('iframe');
        })()`);
        if (!cancelled) throw new Error('Closing while waiting for presentation did not cancel App startup');
      }
      const receipts = await win.webContents.executeJavaScript('window.fixtureCalls');
      const toolValues = receipts.filter(item => item.method === 'mcp.app.callTool')
        .map(item => item.params.arguments.value);
      if (
        JSON.stringify(toolValues) !== JSON.stringify(['initial', 'clicked', 'initial']) ||
        receipts.some(
          item => item.method === 'mcp.app.release' || item.method === 'mcp.app.cancel',
        ) ||
        receipts.filter(item => item.method === 'mcp.app.readResource').length !== Number(workspace) ||
        receipts.filter(item => item.method === 'mcp.app.updateModelContext').length !== 1 ||
        receipts.filter(item => item.method === 'draft').length !== 1
      )
        throw new Error('Unexpected operation receipts');
      fs.writeFileSync(
        path.join(output, 'result.json'),
        JSON.stringify(
          {
            sdkHandshake: true,
            initialAndReopenedViewsAnimateUnderReducedMotion: true,
            initialResult: true,
            toolCalls: toolValues.length,
            sameDocumentExpansionRetainedDraft: retained,
            keyboardCollapse: true,
            expandedCloseReturnsInline: returned,
            teardown: true,
            closeRemovesOverlay: collapsed,
            closeDeclinesPendingDraft: true,
            cancellingMessageDismissesConfirmation: true,
            approvedRichMessageSurvivesProjectionFailure: true,
            closedAppCanReopen: true,
            reopenedAppCanClose: true,
            workspaceHidesDuplicateHeader: true,
            workspaceClosedAppRetainsReopen: true,
            sessionReturnRetainsEditorAndInput: true,
            themeUpdates: true,
            nativeLifecycle: true,
          },
          null,
          2,
        ),
      );
      console.log(
        'MCP Apps Chromium smoke passed: loading animation, handshake, tool call, retained draft, native lifecycle',
      );
      finish(0);
    })
    .catch(error => {
      console.error(error);
      finish(1);
    });
}
