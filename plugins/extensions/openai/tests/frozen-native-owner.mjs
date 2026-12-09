import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { extractFile } = createRequire(import.meta.url)('@electron/asar');

/** Select the unique declaration exported by the same immutable native module. */
export async function importFrozenNativeOwner(runtimeRoot, prefix, symbol, declaration) {
  const directory = path.join(runtimeRoot, 'dist');
  const exportBinding = new RegExp(`^${symbol}(?:\\s+as\\s+([\\w$]+))?$`);
  const matches = [];
  for (const name of (await fs.readdir(directory)).filter(
    name => name.startsWith(prefix) && name.endsWith('.mjs'),
  )) {
    const content = await fs.readFile(path.join(directory, name), 'utf8');
    if (!declaration.test(content)) continue;
    const bindings = [...content.matchAll(/\bexport\s*\{([^{}]*)\}/gu)]
      .flatMap(([, list]) => list.split(',').map(binding => binding.trim()));
    const exported = bindings.map(binding => binding.match(exportBinding)).find(Boolean);
    if (exported) matches.push({ name, content, alias: exported[1] ?? symbol });
  }
  assert.equal(matches.length, 1, 'one actual native owner for ' + symbol);
  const { name, content, alias } = matches[0];
  assert.ok(
    extractFile(path.join(runtimeRoot, 'gateway.asar'), 'dist/' + name).equals(Buffer.from(content)),
    'selected native module matches the immutable archive',
  );
  return (await import(pathToFileURL(path.join(directory, name)).href))[alias];
}
