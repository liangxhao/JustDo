import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

const { syncManagedDocs } = require('../../../scripts/openclaw/sync-managed-docs.cjs') as {
  syncManagedDocs: (repoRoot: string, runtimeRoot: string) => number;
};

test('publishes the indexed product guides and legacy entries with release branding', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-docs-'));
  try {
    const runtime = path.join(root, 'runtime');
    const docs = path.join(runtime, 'docs');
    fs.cpSync('resources/openclaw/docs', path.join(root, 'resources/openclaw/docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ productName: 'ReleaseName' }));
    fs.mkdirSync(path.join(docs, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(docs, 'desktop'));
    fs.writeFileSync(path.join(docs, 'desktop/withdrawn.md'), 'withdrawn');
    fs.writeFileSync(path.join(docs, 'tools/skills.md'), '~/.openclaw/skills is user-managed');
    fs.writeFileSync(path.join(docs, 'tools/native-reference.md'), 'native reference');

    const published = syncManagedDocs(root, runtime);

    expect(published).toBeGreaterThan(0);
    const read = (relative: string) => fs.readFileSync(path.join(docs, relative), 'utf8');
    expect(JSON.parse(read('docs.json')).name).toBe('ReleaseName');
    expect(read('desktop/index.md')).toContain('Operating ReleaseName');
    expect(read('desktop/cli-and-acp.md')).toContain('`releasename-cli`');
    expect(read('tools/skills.md')).toContain('../desktop/skills.md');
    expect(read('tools/native-reference.md')).toBe('native reference');
    expect(fs.existsSync(path.join(docs, 'desktop/withdrawn.md'))).toBe(false);

    const source = path.join(root, 'resources/openclaw/docs');
    const written = fs.readdirSync(source, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.mdx?$/.test(entry.name))
      .map(entry => path.relative(source, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .filter(relative => !/^(?:reference\/templates\/|channels\/|gateway\/config-channels\.md$)/.test(relative));
    for (const relative of written) {
      const content = read(relative);
      expect(content, relative).not.toMatch(/\{\{(?:productName|cliName)\}\}/);
      for (const link of content.matchAll(/\]\(((?:[\w.-]+\/)*[\w.-]+\.md)(?:#[^)]+)?\)/g)) {
        expect(fs.existsSync(path.resolve(docs, path.dirname(relative), link[1])), `${relative} → ${link[1]}`).toBe(true);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
