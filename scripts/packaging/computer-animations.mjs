import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sha256 } from './product.mjs';

export function verifyComputerAnimator(app) {
  const directory = join(app, 'node_modules/@deepseek-ai/dsh-cua-animations/native/bin/win32-x64');
  const executable = join(directory, 'dsh-cua-animator.exe');
  const manifest = join(directory, 'dsh-cua-animator.json');
  const jsonAssembly = join(directory, 'System.Text.Json.dll');
  if (!existsSync(executable) || !existsSync(manifest) || !existsSync(jsonAssembly)) {
    throw new Error('Run npm run setup:computer-animations to prepare the Windows computer animator.');
  }
  const record = JSON.parse(readFileSync(manifest, 'utf8'));
  if (record.platform !== 'win32-x64' || record.sha256 !== sha256(readFileSync(executable))) {
    throw new Error('The Windows computer animator does not match its build record. Run npm run setup:computer-animations.');
  }
  // The official build record covers the EXE. Check the patched net462 assembly independently.
  if (sha256(readFileSync(jsonAssembly)) !== '35161a3f03e5112304809de4603ac41182dcbd003a028518ce67d9ce6727c037') {
    throw new Error('The Windows computer animator needs the patched JSON assembly. Run npm run setup:computer-animations.');
  }
  return executable;
}

export async function probeComputerAnimator(executable, env) {
  const animator = spawn(executable, [], {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: 10000,
  });
  const exited = once(animator, 'close');
  let output = '';
  animator.stdin.on('error', () => { /* Report a broken pipe through the process result. */ });
  animator.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    // EOF shuts the native dispatcher down, so wait for the reply before closing stdin.
    if (output.includes('\n') && !animator.stdin.writableEnded) animator.stdin.end();
  });
  animator.stdin.write(JSON.stringify({ id: 1, method: 'configure', reducedMotion: false }) + '\n');
  const [code] = await exited;
  assert.equal(code, 0, 'The Windows computer animator failed to exit cleanly');
  assert.deepEqual(JSON.parse(output), { id: 1 }, 'The Windows computer animator did not acknowledge configuration');
}
