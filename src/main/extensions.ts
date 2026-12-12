import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { type BrowserWindow, dialog } from 'electron';
import type { ExtensionChange, ExtensionInfo } from '../protocol.js';

import { readExtensions, type Installed } from '../extensions/store.js';
import { writeDocument } from './replace-file.js';

function field(text: string, key: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  return header?.split(/\r?\n/).find(line => line.startsWith(key + ':'))?.slice(key.length + 1)
    .trim().replace(/^['"]|['"]$/g, '');
}

export class ExtensionStore {
  readonly filename: string;
  constructor(private readonly root: string, private readonly testing: boolean, private readonly language: () => string) {
    this.filename = resolve(root, 'extensions.json');
  }

  list(): ExtensionInfo[] {
    return readExtensions(this.filename).map(({ id, name, description, source, enabled, kind }) =>
      ({ id, name, description: kind === 'mcp' ? source : description, enabled, kind }));
  }

  async change(win: BrowserWindow, input: unknown) {
    const change = input as ExtensionChange;
    const items = readExtensions(this.filename);
    if (!change) throw new Error('Missing selection');
    if (change.type === 'toggle' || change.type === 'remove') {
      const index = items.findIndex(item => item.id === change.id);
      if (index < 0) throw new Error('Unknown entry');
      if (change.type === 'remove') items.splice(index, 1);
      else items[index].enabled = !items[index].enabled;
    } else {
      let item: Installed;
      const id = randomUUID();
      if (change.type === 'connect') {
        if (typeof change.name !== 'string' || typeof change.url !== 'string' ||
            !/^[a-zA-Z][\w-]{0,23}$/.test(change.name)) throw new Error('Invalid server name');
        const url = new URL(change.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
          throw new Error('Invalid server URL');
        item = { id, name: change.name, description: url.href, source: url.href, enabled: true, kind: 'mcp' };
      } else if (change.type === 'import' && (change.kind === 'skill' || change.kind === 'plugin')) {
        const plugin = change.kind === 'plugin';
        const file = this.testing ? resolve(this.root, plugin ? 'sample.mjs' : 'SKILL.md') :
          (await dialog.showOpenDialog(win, { properties: ['openFile'],
            filters: [{ name: plugin ? 'Harness' : 'SKILL.md', extensions: [plugin ? 'mjs' : 'md'] }] })).filePaths[0];
        if (!file) return false;
        const stat = statSync(file);
        if (!stat.isFile() || stat.size > (plugin ? 4194304 : 131072)) throw new Error('Invalid input size');
        const source = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
        if (!source.trim()) throw new Error('Empty file');
        const name = plugin ? basename(file, '.mjs') : field(source, 'name') || basename(dirname(file));
        const description = plugin ? 'SHA-256 ' + createHash('sha256').update(source).digest('hex').slice(0, 16)
          : (field(source, 'description') || name).slice(0, 300);
        if (plugin && !this.testing) {
          const zh = this.language() === 'zh';
          const answer = await dialog.showMessageBox(win, {
            type: 'warning', message: zh ? '信任并加载此插件？' : 'Trust and load this plugin?',
            detail: [file, description, zh ? '插件会在本机执行代码，可读取文件、会话和模型密钥。请仅安装可信来源的插件。' :
              'This code can access local files, conversations and API keys. Only install trusted plugins.'].join('\n'),
            buttons: zh ? ['取消', '信任并安装'] : ['Cancel', 'Trust and install'], cancelId: 0, defaultId: 0,
          });
          if (answer.response !== 1) return false;
        }
        item = { id, kind: change.kind, name, description, source, enabled: true };
      } else throw new Error('Invalid action');
      const replacing = change.id;
      const existing = items.find(row => row.kind === item.kind && row.id === replacing);
      if (replacing !== undefined && !existing) throw new Error('Unknown entry');
      if (items.some(row => row.kind === item.kind && row.name === item.name && row.id !== replacing))
        throw new Error('Already installed');
      if (existing) Object.assign(existing, item, { id: existing.id, enabled: existing.enabled });
      else items.push(item);
    }
    await writeDocument(this.filename, JSON.stringify(items));
    return true;
  }
}
