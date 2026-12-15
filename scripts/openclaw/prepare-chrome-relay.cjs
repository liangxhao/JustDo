'use strict';

const fs = require('node:fs');
const path = require('node:path');

function prepareChromeRelay(runtimeRoot) {
  const dist = path.join(runtimeRoot, 'dist');
  const pairingChunks = fs.readdirSync(dist).filter(name => /^extension-pairing-[\w-]+\.mjs$/.test(name));
  const [pairingChunk] = pairingChunks;
  if (pairingChunks.length !== 1) {
    throw new Error('Expected one Chrome extension pairing implementation in the locked OpenClaw runtime.');
  }
  // The lock pins the package, while the emitter chooses its chunk name and export alias.
  const pairingSource = fs.readFileSync(path.join(dist, pairingChunk), 'utf8');
  const pairingExport = pairingSource.match(
    /\bexport\s*\{[^}]*\bbuildBrowserExtensionPairing\s+as\s+([\w$]+)\b/,
  )?.[1];
  if (!pairingExport) throw new Error('The locked OpenClaw pairing implementation has no expected export.');

  const daemonFile = 'relay-daemon-entry.js';
  const daemonSource = fs.readFileSync(path.join(dist, 'extensions', 'browser', daemonFile));
  // This location preserves the bundled daemon's ../../ imports and is outside plugin discovery.
  const target = path.join(dist, 'chrome', 'relay');
  fs.mkdirSync(target, { recursive: true });
  const daemonTarget = path.join(target, daemonFile);
  // The daemon observes replacement of its own entry and retires on an actual update.
  if (!fs.existsSync(daemonTarget) || !fs.readFileSync(daemonTarget).equals(daemonSource)) {
    fs.writeFileSync(daemonTarget, daemonSource);
  }
  fs.writeFileSync(path.join(target, 'pair.mjs'), `import { ${pairingExport} as buildBrowserExtensionPairing } from '../../${pairingChunk}';

try {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const cfg = JSON.parse(input);
  const result = await buildBrowserExtensionPairing({ cfg });
  process.stdout.write(JSON.stringify(result) + '\\n');
} catch {
  process.exitCode = 1;
}
`, 'utf8');
}

module.exports = { prepareChromeRelay };
