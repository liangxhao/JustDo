'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveBuilderProductMetadata } = require('../packaging/electron-builder-product-metadata.cjs');
const { getAgentCliCommandName } = require('../../src/shared/integrations/agentCli.ts');

const VERBATIM_PATHS = ['reference/templates', 'channels', 'gateway/config-channels.md'];

function syncManagedDocs(repoRoot, runtimeRoot) {
  const sourceRoot = path.join(repoRoot, 'resources', 'openclaw', 'docs');
  const targetRoot = path.join(runtimeRoot, 'docs');
  const metadata = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const { productName } = resolveBuilderProductMetadata(metadata.productName);
  const values = { productName, cliName: getAgentCliCommandName(productName) };
  const files = new Map();

  function collect(directory, segments = []) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const parts = [...segments, entry.name];
      const relative = parts.join('/');
      if (VERBATIM_PATHS.includes(relative)) continue;
      const source = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        collect(source, parts);
      } else if (entry.isFile() && (relative === 'docs.json' || /\.mdx?$/.test(relative))) {
        const content = fs.readFileSync(source, 'utf8');
        files.set(relative, content.replace(/\{\{(productName|cliName)\}\}/g, (_, name) => values[name]));
      }
    }
  }

  collect(sourceRoot);
  const index = JSON.parse(files.get('docs.json'));
  for (const group of index.navigation.groups) {
    for (const page of group.pages) {
      if (!files.has(`${page}.md`)) throw new Error(`Missing managed docs index page: ${page}.md`);
    }
  }

  for (const relative of VERBATIM_PATHS) {
    const source = path.join(sourceRoot, relative);
    if (!fs.existsSync(source)) throw new Error(`OpenClaw doc source not found: ${source}`);
  }

  // Remove withdrawn content from these two product-owned subtrees on resync.
  for (const relative of ['channels', 'desktop']) {
    fs.rmSync(path.join(targetRoot, relative), { recursive: true, force: true });
  }
  for (const relative of VERBATIM_PATHS) {
    const target = path.join(targetRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(sourceRoot, relative), target, { recursive: true, force: true });
  }
  for (const [relative, content] of files) {
    const target = path.join(targetRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}

module.exports = { syncManagedDocs };
