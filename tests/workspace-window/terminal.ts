import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { showLauncher } from './panel.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyTerminal({ run, click, check, capture, directory }: Harness) {
  const folder = realpathSync.native(resolve(directory, 'workspace'));
  const windows = process.platform === 'win32';
  async function submit(line: string) {
    await run(`input('#terminal-input', ${JSON.stringify(line)})`);
    await check('shell line ready', `q('#terminal-input')?.value === ${JSON.stringify(line)}`);
    await click('#terminal-send');
    await check('shell accepted line', "q('#terminal-input')?.value === ''");
  }

  await click('#tool-terminal');
  await check('explicit shell start', "q('#terminal-start:enabled') && !q('#terminal-input')");
  assert.equal(await run("window.harness.terminal.start('not-the-session')"), null);
  await click('#terminal-start');
  await check('terminal ready', "q('#terminal-input') && q('#terminal-output .xterm-rows') && q('#terminal-size').textContent");
  await submit(windows ? "$sample='测试'; (Get-Location).Path" : "sample='测试'; pwd");
  await check('selected working directory', `q('#terminal-output .xterm-rows')?.textContent.replaceAll('\\u00a0',' ').includes(${JSON.stringify(folder)})`);
  await submit(windows ? "Write-Output ('本地-' + $sample)" : 'echo "本地-$sample"');
  await check('persistent local shell', "q('#terminal-output')?.textContent.includes('本地-测试')");
  if (windows && existsSync(resolve(__dirname, '../build/runtimes/python-win/python.exe'))) {
    await submit("python -c 'import sys; print(sys.executable.split(chr(92))[-2:])'");
    await check('terminal uses bundled Python', `q('#terminal-output')?.textContent.includes(${JSON.stringify("['python-win', 'python.exe']")})`);
  }
  await capture('desktop-terminal.png');
  await click('#panel-home');
  await check('terminal tab retained', "q('[data-panel-tab=terminal]') && q('#tool-terminal')");
  await click('[data-panel-tab=terminal]');
  await check('return to existing terminal', "q('#terminal-output')?.textContent.includes('本地-测试')");
  const before = await run<string>("q('#terminal-size').textContent");
  await run("q('.panel-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
  await check('resize terminal', `q('#terminal-size').textContent !== ${JSON.stringify(before)}`);
  const [cols, rows] = (await run<string>("q('#terminal-size').textContent")).split(' × ').map(Number);
  if (windows) {
    await submit("Write-Output ('console-'+[Console]::WindowWidth+'-'+[Console]::WindowHeight)");
    await check('native PTY dimensions', `q('#terminal-output').textContent.includes('console-${cols}-${rows}')`);
    await submit("$e=[char]27;[Console]::Write($e+'[?1049h'+$e+'[2J'+$e+'[Hactive-'+'screen');" +
      "$k=[Console]::ReadKey($true);[Console]::WriteLine($e+'[?1049lGot-'+$k.Key)");
    await check('alternate screen', "q('#terminal-output .xterm-rows').textContent.includes('active-screen') && !q('#terminal-output .xterm-rows').textContent.includes('console-')");
    await run("q('#terminal-output textarea').focus()");
    await run("q('#terminal-output textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',code:'ArrowUp',keyCode:38,bubbles:true,cancelable:true}))");
    await check('raw arrow key and normal screen', "q('#terminal-output .xterm-rows').textContent.includes('Got-UpArrow')");
  }
  await run("q('.panel-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
  await run("input('#terminal-input', '尚未发送')");
  await click('[data-testid=toggle-workspace]');
  await check('collapsed terminal', "!q('#terminal-input')?.checkVisibility()");
  await click('[data-testid=toggle-workspace]');
  await click('#nav-plugins');
  await check('terminal behind catalog', "q('.catalog') && !q('#terminal-input')?.checkVisibility()");
  await click('#nav-home');
  await check('unsubmitted input retained', "q('#terminal-input')?.checkVisibility() && q('#terminal-input').value === '尚未发送'");
  await click('#panel-close');
  await check('terminal closed', "q('#tool-terminal') && !q('#terminal-input')");

  await click('#tool-terminal');
  await check('new terminal tab', "q('#terminal-start:enabled') && !q('#terminal-output')");
  await click('#terminal-start');
  await check('prior shell released', "q('#terminal-stop') && q('#terminal-input')");
  await click('#terminal-stop');
  await check('process stopped', "q('#terminal-start:enabled') && !q('#terminal-input')");
  await click('#terminal-start');
  await check('restart after stop', "q('#terminal-input')");
  await run(`input('#terminal-input', ${JSON.stringify(windows ?
    "Write-Output ('a' * 200000 + 'final-' + 'line'); exit" : "printf '%200000s%s%s' a final- line; exit")})`);
  await click('#terminal-send');
  await check('drain final output on shell exit', "q('#terminal-start:enabled') && q('#terminal-output .xterm-rows')?.textContent.includes('final-line')", 30000);
  await click('#panel-close');
  await check('terminal tab and shell released', "!q('#terminal-start, [data-panel-tab=terminal]')");
  const waitForInput = windows
    ? "[Console]::Write(('idle-'+'ready'));[void][Console]::ReadKey($true)"
    : "printf '%s%s' idle- ready; IFS= read -r unused";
  const idleResult = await run(`(async () => {
    const terminal = window.harness.terminal;
    const ticket = await terminal.start((await window.harness.state()).sessionId);
    if (!ticket) throw new Error('Unable to start terminal for idle read');
    let timeout;
    async function observe() {
      if (!await terminal.write(ticket, ${JSON.stringify(waitForInput + '\r')})) throw new Error('Terminal input rejected');
      let text = '';
      while (!text.includes('idle-ready')) {
        const result = await terminal.read(ticket);
        if (result.exited || !result.text) throw new Error('Terminal read completed without output');
        text = (text + result.text).slice(-4096);
      }
      for (;;) {
        const pending = terminal.read(ticket);
        let timer;
        const batch = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, 150); })])
          .finally(() => clearTimeout(timer));
        if (!batch) {
          await terminal.close(ticket);
          return pending;
        }
        if (batch.exited || !batch.text) throw new Error('Terminal returned an empty batch while waiting for keyboard input');
      }
    }
    try {
      const deadline = new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Timed out verifying idle terminal read')), 12000);
      });
      return await Promise.race([observe(), deadline]);
    } finally {
      clearTimeout(timeout);
      await terminal.close(ticket);
    }
  })()`);
  assert.deepEqual(idleResult, { text: '', exited: true, code: null });
  await showLauncher({ run, click, check });
}
