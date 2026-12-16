import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { type BrowserWindow, dialog, safeStorage, shell } from 'electron';
import { BundledExtensionFolder, type ExtensionChange, type ExtensionInfo } from '../../../shared/protocol.js';
import { drawioAssetDirectory } from '../app/drawioHost.js';

import { parseExtensions, readExtensions, type Installed } from '../../../node/plugins/store.js';
import { bundlePath, installBundle, readBundle, readExtensionConfigurationManifest } from '../../../node/plugins/bundle.js';
import { extensionConfigurationFields, updateExtensionConfiguration } from '../../../node/plugins/extension-configuration.js';
import { extensionOutboundHeaderManifest, outboundHeaderManifestDigest, parseOutboundHeaderManifest } from '../../../node/plugins/outbound-header-policy.js';
import { connection, credential, environment, scope } from '../../../node/plugins/mcp.js';
import { withJsonFile, writeDocument } from '../../storage/replace-file.js';
import type { OAuthRequest } from '../../../shared/plugins/oauth.js';
import { McpTokens } from '../mcp/mcp-tokens.js';
import { readInstalledOutboundHeaderManifest } from '../../core/network/outbound-header-policy.js';
import { mainLog } from '../../core/logging/logger.js';

const bundledFolders = new Map<string, string>([
  [BundledExtensionFolder.AskUserQuestion, resolve(__dirname, '../node_modules/@deepseek-ai/dsh-tool-ask-user')],
  [BundledExtensionFolder.TaskChecklist, resolve(__dirname, '../node_modules/@deepseek-ai/dsh-tool-todo')],
  [BundledExtensionFolder.Drawio, drawioAssetDirectory],
]);

function checkStorage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable');
}

function encrypt(value: string) {
  checkStorage();
  return safeStorage.encryptString(value).toString('base64');
}

function field(text: string, key: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  return header?.split(/\r?\n/).find(line => line.startsWith(key + ':'))?.slice(key.length + 1)
    .trim().replace(/^['"]|['"]$/g, '');
}

function policyDigest(bytes: Buffer | undefined) {
  if (bytes === undefined) return;
  parseOutboundHeaderManifest(bytes);
  return outboundHeaderManifestDigest(bytes);
}

function extensionConfiguration(root: string, item: Installed) {
  const manifest = readExtensionConfigurationManifest(root, item);
  if (manifest === undefined) return;
  const fields = extensionConfigurationFields(manifest, item.configuration);
  if (!fields.length) return;
  const revision = createHash('sha256').update(JSON.stringify([item.bundle, item.source, fields])).digest('hex');
  return { manifest, fields, revision };
}

function compatibleExtensionConfiguration(root: string, previous: Installed, manifest: unknown) {
  if (!previous.configuration) return;
  const previousFields = new Map(extensionConfiguration(root, previous)?.fields.map(field => [field.path, field.value]));
  const changes = extensionConfigurationFields(manifest, previous.configuration).flatMap(({ path, value }) =>
    value !== undefined && previousFields.get(path) === value ? [{ path, value }] : []);
  if (changes.length) return updateExtensionConfiguration(manifest, {}, changes);
}

export class ExtensionStore {
  readonly filename: string;
  private readonly tokens: McpTokens;
  private readonly retired = new Set<string>();
  constructor(private readonly root: string, private readonly testing: boolean, private readonly language: () => string) {
    this.filename = resolve(root, 'extensions.json');
    this.tokens = new McpTokens(root, {
      encrypt, decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
    }, url => shell.openExternal(url));
  }

  list(): ExtensionInfo[] {
    return readExtensions(this.filename).map(item => {
      const { id, name, description, source, enabled, kind, stdio,
        auth, directory, bundle, oauth, grant, revocable, version, bundleComponents } = item;
      // Older installs stored the trust prompt fingerprint as the description.
      const pluginFingerprint = kind === 'plugin' && /^SHA-256 [0-9a-f]{16}$/.test(description);
      const config = extensionConfiguration(this.root, item);
      return { id, name, description: kind === 'mcp' ? source : pluginFingerprint ? '' : description,
        enabled, kind, stdio, auth, directory, canOpenFolder: kind === 'plugin' && !!bundle,
        oauth, authorized: !!grant, revocable, version, bundleComponents,
        ...(config && { configurationFields: config.fields, configurationRevision: config.revision }) };
    });
  }

  async openFolder(id: unknown): Promise<boolean> {
    if (typeof id !== 'string') return false;
    try {
      let folder = bundledFolders.get(id);
      if (!folder) {
        const entry = readExtensions(this.filename).find(item => item.id === id && item.kind === 'plugin');
        if (!entry?.bundle) return false;
        folder = bundlePath(realpathSync(this.root), entry.bundle);
      }
      return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true && await shell.openPath(folder) === '';
    } catch {
      return false;
    }
  }

  enabledHttpEndpoints() {
    try {
      return readExtensions(this.filename)
        .filter(item => item.kind === 'mcp' && item.enabled && !item.stdio)
        .map(item => item.source);
    } catch { return []; } // The Host reports invalid extension catalogs.
  }

  cancelAuthorization() { this.tokens.cancel(); }

  async access(request: OAuthRequest) {
    const current = () => readExtensions(this.filename).find(entry =>
      entry.id === request.id && entry.kind === 'mcp' && entry.grant && entry.enabled && scope(entry) === request.binding);
    const item = current();
    if (!item || (request.rejected !== undefined && typeof request.rejected !== 'string')) return;
    const result = await this.tokens.access(item, request.rejected);
    if (current()) return result;
  }

  credentials() {
    const secrets: Record<string, { scope: string; value: string }> = {};
    try {
      for (const item of readExtensions(this.filename)) {
        if (item.enabled && item.kind === 'mcp' && item.auth !== 'OAuth' && item.encrypted) {
          try {
            const data = JSON.parse(safeStorage.decryptString(Buffer.from(item.encrypted, 'base64')));
            if (data.scope === scope(item) && typeof data.value === 'string') secrets[item.id] = data;
          } catch { /* Only this connection fails if a credential cannot be opened. */ }
        }
      }
    } catch { /* The Host validates the extension list independently. */ }
    return secrets;
  }

  cleanup() {
    for (const bundle of this.retired) {
      try {
        rmSync(bundlePath(this.root, bundle), { recursive: true, force: true });
        this.retired.delete(bundle);
      } catch { /* A locked retired bundle is no longer referenced by the catalog. */ }
    }
  }

  private async trust(win: BrowserWindow, detail: string, program = false) {
    if (this.testing) return true;
    const zh = this.language() === 'zh';
    const answer = await dialog.showMessageBox(win, {
      type: 'warning', message: program ? (zh ? '信任并启动本地服务？' : 'Trust and start this server?') :
        (zh ? '信任并加载此插件？' : 'Trust and load this plugin?'),
      detail: detail + '\n\n' + (program ?
        (zh ? '该程序将在每次启用的主会话服务启动时以你的权限运行，可访问本机文件和网络。' :
          'This program runs with your permissions whenever the main host starts while enabled. It can access local files and the network.') :
        (zh ? '插件会在本机执行代码，可读取文件、会话和模型密钥。请仅安装可信来源的插件。' :
          'This code can access local files, conversations and API keys. Only install trusted plugins.')),
      buttons: zh ? ['取消', '信任并保存'] : ['Cancel', 'Trust and save'], cancelId: 0, defaultId: 0,
    });
    return answer.response === 1;
  }

  private configure(change: Extract<ExtensionChange, { type: 'configure' }>) {
    const read = () => readFileSync(this.filename, 'utf8');
    return withJsonFile(this.filename, async save => {
      const original = read();
      const items = parseExtensions(original);
      const index = items.findIndex(item => item.id === change.id);
      const previous = items[index];
      const config = previous && extensionConfiguration(this.root, previous);
      if (!config || change.revision !== config.revision) throw new Error('Extension configuration changed');
      const overrides = updateExtensionConfiguration(config.manifest, previous.configuration ?? {}, change.changes);
      const configuration = Object.keys(overrides).length ? overrides : undefined;
      if (JSON.stringify(previous.configuration) === JSON.stringify(configuration)) return false;
      items[index] = { ...previous, configuration };
      await save(items, () => read() === original);
      return previous.enabled;
    });
  }

  async change(win: BrowserWindow, input: unknown) {
    const change = input as ExtensionChange;
    if (!change || change.type === 'cancelAuthorization') throw new Error('Missing selection');
    if (change.type === 'configure') return this.configure(change);
    const items = readExtensions(this.filename);
    const previous = change.id ? items.find(row => row.id === change.id) : undefined;
    let incoming: { name: string; files: Map<string, Buffer> } | undefined;
    let authorized: Installed | undefined;
    const previousGrant = previous?.grant;
    if (change.type === 'reconnect') return previous?.kind === 'mcp' && previous.enabled;
    if (change.type === 'revoke') {
      if (!previous?.grant || previous.auth !== 'OAuth') throw new Error('Not authorized');
      if (previous.revocable) {
        try { await this.tokens.revoke(previous); }
        catch { throw new Error('MCP revocation not confirmed'); }
      }
      items[items.indexOf(previous)] = { ...previous, enabled: false, grant: undefined, revocable: undefined };
    } else if (change.type === 'toggle' || change.type === 'remove') {
      if (!previous) throw new Error('Unknown entry');
      const index = items.indexOf(previous);
      if (change.type === 'remove') items.splice(index, 1);
      else {
        if (previous.auth === 'OAuth' && !previous.grant) throw new Error('Authorization required');
        const enabled = !previous.enabled;
        const hash = enabled && previous.kind === 'plugin' && previous.bundle
          ? policyDigest(readInstalledOutboundHeaderManifest(this.root, previous.bundle))
          : previous.outboundHeaderPolicyHash;
        items[index] = { ...previous, enabled, outboundHeaderPolicyHash: hash };
      }
    } else {
      let item: Installed;
      const id = randomUUID();
      if (change.type === 'connect') {
        item = { id: previous?.id ?? id, ...connection(change), enabled: true, kind: 'mcp' };
        if (!item.oauth) item.encrypted = credential(change, item, previous, encrypt);
        if (item.stdio) {
          const keys = change.auth === 'env' && change.secret ? '\nENV: ' + Object.keys(environment(change.secret)).join(', ')
            : item.auth === 'env' ? (this.language() === 'zh' ? '\n沿用原有环境变量' : '\nReuse stored environment') : '';
          if (!await this.trust(win, item.source + keys, true)) return false;
        }
      } else if (change.type === 'import' && change.directory && (change.kind === 'plugin' || change.kind === 'skill')) {
        const folder = this.testing ? resolve(this.root, change.kind + '-package') :
          (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0];
        if (!folder) return false;
        const pack = readBundle(folder, change.kind === 'skill');
        const base = { id, enabled: true, source: pack.source, directory: true };
        if (pack.kind === 'skill') {
          const name = field(pack.source, 'name') || pack.fallback;
          item = { ...base, kind: 'skill', name, description: (field(pack.source, 'description') || name).slice(0, 300),
            materials: pack.materials };
        } else {
          const hash = policyDigest(pack.files.get(extensionOutboundHeaderManifest));
          if (!await this.trust(win, [folder, pack.version ? pack.name + '@' + pack.version : pack.name,
            ...(pack.rows?.filter(row => row.enabled).map(row => row.name) ?? [pack.source]), pack.fingerprint].join('\n'))) return false;
          const bundle = 'plugin-' + id;
          incoming = { name: bundle, files: pack.files };
          item = { ...base, kind: 'plugin', name: pack.name, description: pack.description, bundle, version: pack.version,
            bundleComponents: pack.rows?.map(({ id: componentId, name, enabled }) => ({ id: componentId, name, enabled })),
            configuration: previous && !pack.rows ? compatibleExtensionConfiguration(this.root, previous, pack.manifest) : undefined,
            outboundHeaderPolicyHash: hash };
        }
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
        const description = plugin ? '' : (field(source, 'description') || name).slice(0, 300);
        if (plugin) {
          const fingerprint = 'SHA-256 ' + createHash('sha256').update(source).digest('hex').slice(0, 16);
          if (!await this.trust(win, [file, fingerprint].join('\n'))) return false;
        }
        item = { id, kind: change.kind, name, description, source, enabled: true };
      } else throw new Error('Invalid action');
      const replacing = change.id;
      const existing = items.find(row => row.kind === item.kind && row.id === replacing);
      if (replacing !== undefined && !existing) throw new Error('Unknown entry');
      if (existing?.kind === 'plugin' && existing.name !== item.name) throw new Error('Plugin package must keep its name');
      if (items.some(row => row.kind === item.kind && row.name === item.name && row.id !== replacing))
        throw new Error('Already installed');
      if (item.oauth) {
        checkStorage();
        try { item = authorized = await this.tokens.authorize(item); }
        catch { throw new Error('MCP authorization failed'); }
      }
      if (existing) items[items.indexOf(existing)] = { ...item, id: existing.id, enabled: existing.enabled };
      else items.push(item);
    }
    if (incoming) installBundle(this.root, incoming.name, incoming.files);
    try { await writeDocument(this.filename, JSON.stringify(items)); }
    catch (error) {
      if (authorized) await this.tokens.erase(authorized);
      if (incoming) this.retired.add(incoming.name);
      this.cleanup();
      throw error;
    }
    if (previous && previousGrant && !items.some(entry => entry.grant === previousGrant))
      await this.tokens.erase(previous).catch(() => mainLog.warn('Extensions', 'Could not remove retired OAuth credential'));
    if (previous?.bundle && !items.some(item => item.bundle === previous.bundle)) this.retired.add(previous.bundle);
    return true;
  }
}
