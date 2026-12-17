import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { type BrowserWindow, dialog, safeStorage, shell } from 'electron';
import type { ExtensionChange, ExtensionInfo } from '../../../shared/protocol.js';

import type { Installed } from '../../../node/plugins/store.js';
import { bundlePath, installBundle, readBundle, readExtensionConfigurationManifest } from '../../../node/plugins/bundle.js';
import { readDesktopProfileEntries, readDesktopProfileInventory } from '../../../node/plugins/dsh-profile.js';
import { extensionConfigurationFields, updateExtensionConfiguration } from '../../../node/plugins/extension-configuration.js';
import { readExtensionEntries, readExtensionProfile, writeExtensionProfile } from '../../../node/plugins/extension-profile.js';
import { mcpProfileFilename, readMcpEntries, writeMcpProfile, type McpProfileCredential } from '../../../node/plugins/mcp-profile.js';
import { extensionOutboundHeaderManifest, outboundHeaderManifestDigest, parseOutboundHeaderManifest } from '../../../node/plugins/outbound-header-policy.js';
import { connection, credential, environment, scope } from '../../../node/plugins/mcp.js';
import { writeDocument } from '../../storage/replace-file.js';
import type { OAuthRequest } from '../../../shared/plugins/oauth.js';
import { McpCredentials } from '../mcp/mcp-credentials.js';
import { McpTokens } from '../mcp/mcp-tokens.js';
import { readInstalledOutboundHeaderManifest } from '../../core/network/outbound-header-policy.js';
import { mainLog } from '../../core/logging/logger.js';

function checkStorage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable');
}

function encrypt(value: string) {
  checkStorage();
  return safeStorage.encryptString(value).toString('base64');
}

function policyDigest(bytes: Buffer | undefined) {
  if (bytes === undefined) return;
  parseOutboundHeaderManifest(bytes);
  return outboundHeaderManifestDigest(bytes);
}

function extensionConfiguration(root: string, item: Installed) {
  try {
    const manifest = readExtensionConfigurationManifest(root, item);
    if (manifest === undefined) return;
    const fields = extensionConfigurationFields(manifest, item.configuration);
    if (!fields.length) return;
    const revision = createHash('sha256').update(JSON.stringify([item.bundle, item.source, fields])).digest('hex');
    return { manifest, fields, revision };
  } catch { /* Invalid optional declarations leave the rest of the inventory available. */ }
}

function compatibleExtensionConfiguration(root: string, previous: Installed, manifest: unknown) {
  if (!previous.configuration) return;
  const previousFields = new Map(extensionConfiguration(root, previous)?.fields.map(field => [field.path, field.value]));
  const changes = extensionConfigurationFields(manifest, previous.configuration).flatMap(({ path, value }) =>
    value !== undefined && previousFields.get(path) === value ? [{ path, value }] : []);
  if (changes.length) return updateExtensionConfiguration(manifest, {}, changes);
}

export class ExtensionStore {
  readonly mcpProfilePath: string;
  private readonly tokens: McpTokens;
  private readonly secrets: McpCredentials;
  private readonly retired = new Set<string>();
  constructor(private readonly root: string, private readonly profileDirectory: string, private readonly testing: boolean,
    private readonly language: () => string, private readonly installAnchor = resolve(__dirname, '../package.json')) {
    this.mcpProfilePath = mcpProfileFilename(profileDirectory);
    const secureStorage = {
      encrypt, decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
    } satisfies ConstructorParameters<typeof McpCredentials>[1];
    this.tokens = new McpTokens(root, secureStorage, url => shell.openExternal(url));
    this.secrets = new McpCredentials(root, secureStorage);
  }

  private mcpRecords() {
    const rows = readDesktopProfileEntries(this.profileDirectory, this.installAnchor);
    return readMcpEntries(rows, (id, reference) => this.secrets.read(id, reference));
  }

  records(): Installed[] {
    const rows = readDesktopProfileEntries(this.profileDirectory, this.installAnchor);
    return [...readExtensionEntries(rows), ...readMcpEntries(rows, (id, reference) => this.secrets.read(id, reference))];
  }

  private inventory() {
    return readDesktopProfileInventory(this.profileDirectory, this.installAnchor);
  }

  list(): ExtensionInfo[] {
    const { rows, writable } = this.inventory();
    const items = [...readExtensionEntries(rows), ...readMcpEntries(rows, (id, reference) => this.secrets.read(id, reference))];
    return items.map(item => {
      const { id, name, description, source, enabled, kind, stdio,
        auth, directory, bundle, oauth, grant, revocable, version, bundleComponents } = item;
      const config = extensionConfiguration(this.root, item);
      return { id, name, description: kind === 'mcp' ? source : description,
        enabled, kind, stdio, auth, directory, canOpenFolder: kind === 'plugin' && !!bundle && directory === true,
        oauth, authorized: !!grant, revocable, version, bundleComponents,
        readOnly: item.readOnly || !writable.has(id) ? true : undefined,
        ...(config && { configurationFields: config.fields, configurationRevision: config.revision }) };
    });
  }

  async openFolder(id: unknown): Promise<boolean> {
    if (typeof id !== 'string') return false;
    try {
      const entry = readExtensionEntries(readDesktopProfileEntries(this.profileDirectory, this.installAnchor)).find(item => item.id === id);
      if (!entry?.bundle || !entry.directory) return false;
      const folder = bundlePath(realpathSync(this.root), entry.bundle);
      return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true && await shell.openPath(folder) === '';
    } catch {
      return false;
    }
  }

  cancelAuthorization() { this.tokens.cancel(); }

  async access(request: OAuthRequest) {
    const current = () => this.mcpRecords().find(entry =>
      entry.id === request.id && entry.grant && entry.enabled && scope(entry) === request.binding);
    const item = current();
    if (!item || (request.rejected !== undefined && typeof request.rejected !== 'string')) return;
    const result = await this.tokens.access(item, request.rejected);
    if (current()) return result;
  }

  mcpBootstrap() {
    const endpoints: string[] = [];
    const credentials: Record<string, { scope: string; value: string; reference?: string }> = {};
    const mcpCredentials: Record<string, McpProfileCredential> = {};
    try {
      for (const item of this.mcpRecords()) {
        if (!item.enabled) continue;
        if (!item.stdio) endpoints.push(item.source);
        if (item.auth === 'OAuth' && item.oauth) {
          const { issuer, port } = item.oauth;
          mcpCredentials[item.id] = { reference: item.credentialReference, oauth: { issuer, port },
            grant: item.grant, revocable: item.revocable };
        } else if (item.encrypted) {
          try {
            const data = JSON.parse(safeStorage.decryptString(Buffer.from(item.encrypted, 'base64')));
            if (data.scope === scope(item) && typeof data.value === 'string')
              credentials[item.id] = { scope: data.scope, value: data.value, reference: item.credentialReference };
          } catch { /* Only this connection fails if a credential cannot be opened. */ }
        }
      }
    } catch { /* The Host reports invalid extension catalogs. */ }
    return { endpoints, credentials, mcpCredentials };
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

  async change(win: BrowserWindow, input: unknown) {
    const change = input as ExtensionChange;
    if (!change || change.type === 'cancelAuthorization') throw new Error('Missing selection');
    if (change.type === 'configure') return this.changeExtension(win, change);
    const mcp = this.mcpRecords();
    if (change.type === 'connect' || change.type === 'revoke' || change.type === 'reconnect' ||
        (change.type === 'toggle' || change.type === 'remove') && mcp.some(item => item.id === change.id))
      return this.changeMcp(win, change, mcp);
    return this.changeExtension(win, change);
  }

  private async changeMcp(win: BrowserWindow, change: Exclude<ExtensionChange, { type: 'cancelAuthorization' }>,
    before: ReturnType<ExtensionStore['mcpRecords']>) {
    const previous = change.id ? before.find(row => row.id === change.id) : undefined;
    const oldReference = previous?.credentialReference;
    let metadata = previous && this.secrets.read(previous.id, oldReference);
    let next: Installed | undefined;
    let authorized: Installed | undefined;
    let prepared: McpProfileCredential | undefined;
    if (change.type === 'reconnect') return previous?.enabled ?? false;
    if (change.type === 'import' || change.id && !previous) throw new Error('Unknown MCP entry');
    if (previous && (previous.readOnly || !this.inventory().writable.has(previous.id)))
      throw new Error('Edit this MCP server in its Harness profile');
    try {
      if (change.type === 'revoke') {
        if (!previous?.grant || previous.auth !== 'OAuth' || !previous.oauth) throw new Error('Not authorized');
        if (previous.revocable) {
          try { await this.tokens.revoke(previous); }
          catch { throw new Error('MCP revocation not confirmed'); }
        }
        next = { ...previous, enabled: false, grant: undefined, revocable: undefined };
        const { issuer, port } = previous.oauth;
        metadata = prepared = await this.secrets.prepare(previous.id, { oauth: { issuer, port } });
      } else if (change.type === 'toggle') {
        if (!previous) throw new Error('Unknown MCP entry');
        if (previous.auth === 'OAuth' && !previous.grant) throw new Error('Authorization required');
        next = { ...previous, enabled: !previous.enabled };
      } else if (change.type === 'connect') {
        next = { id: previous?.id ?? randomUUID(), ...connection(change), enabled: previous?.enabled ?? true, kind: 'mcp' };
        if (before.some(row => row.name === next?.name && row.id !== next?.id)) throw new Error('Already installed');
        const names = next.auth === 'env' && change.secret ? Object.keys(environment(change.secret)) : metadata?.environment;
        if (next.stdio) {
          const detail = change.secret && names?.length ? '\nENV: ' + names.join(', ') :
            next.auth === 'env' ? (this.language() === 'zh' ? '\n沿用原有环境变量' : '\nReuse stored environment') : '';
          if (!await this.trust(win, next.source + detail, true)) return false;
        }
        if (next.oauth) {
          checkStorage();
          const { issuer, port } = next.oauth;
          try { next = authorized = await this.tokens.authorize(next); }
          catch { throw new Error('MCP authorization failed'); }
          metadata = prepared = await this.secrets.prepare(next.id, {
            oauth: { issuer, port }, grant: next.grant, revocable: next.revocable,
          });
        } else {
          next.encrypted = credential(change, next, previous, encrypt);
          if (!next.encrypted) metadata = undefined;
          else if (next.encrypted !== previous?.encrypted || !metadata) {
            metadata = prepared = await this.secrets.prepare(next.id, { encrypted: next.encrypted, environment: names });
          }
        }
      } else if (change.type === 'remove') {
        metadata = undefined;
      }
      const entryId = (next ?? previous)?.id;
      if (!entryId) throw new Error('Unknown MCP entry');
      const items: Installed[] = before.filter(item => item.id !== entryId);
      if (next) items.push(next);
      mkdirSync(dirname(this.mcpProfilePath), { recursive: true });
      await writeMcpProfile(this.mcpProfilePath, items, (filename, content, current) =>
        writeDocument(filename, content, () => current() && (!previous || this.inventory().writable.has(entryId))),
      (id, reference) => reference ? this.secrets.read(id, reference) : id === entryId ? metadata : undefined, before);
    } catch (error) {
      if (authorized) await this.tokens.erase(authorized).catch(() => mainLog.warn('Extensions', 'Could not remove uncommitted OAuth credential'));
      if (prepared?.reference) await this.secrets.erase(prepared.reference).catch(() => mainLog.warn('Extensions', 'Could not remove uncommitted MCP credential'));
      throw error;
    }
    if (previous?.grant && previous.grant !== next?.grant)
      await this.tokens.erase(previous).catch(() => mainLog.warn('Extensions', 'Could not remove retired OAuth credential'));
    if (oldReference && oldReference !== metadata?.reference)
      await this.secrets.erase(oldReference).catch(() => mainLog.warn('Extensions', 'Could not remove retired MCP credential'));
    return true;
  }

  private async changeExtension(win: BrowserWindow, change: Exclude<ExtensionChange, { type: 'cancelAuthorization' }>) {
    const before = readExtensionProfile(this.mcpProfilePath);
    const items = [...before];
    const previous = change.id ? items.find(row => row.id === change.id) : undefined;
    if (change.id && !this.inventory().writable.has(change.id))
      throw new Error('Edit this extension in its Harness profile');
    let incoming: { name: string; files: Map<string, Buffer> } | undefined;
    if (change.type === 'configure') {
      const config = previous && extensionConfiguration(this.root, previous);
      if (!previous || !config || change.revision !== config.revision) throw new Error('Extension configuration changed');
      const overrides = updateExtensionConfiguration(config.manifest, previous.configuration ?? {}, change.changes);
      const configuration = Object.keys(overrides).length ? overrides : undefined;
      if (JSON.stringify(previous.configuration) === JSON.stringify(configuration)) return false;
      items[items.indexOf(previous)] = { ...previous, configuration };
    } else if (change.type === 'toggle' || change.type === 'remove') {
      if (!previous) throw new Error('Unknown extension');
      const index = items.indexOf(previous);
      if (change.type === 'remove') items.splice(index, 1);
      else {
        const enabled = !previous.enabled;
        const hash = enabled && previous.bundle
          ? policyDigest(readInstalledOutboundHeaderManifest(this.root, previous.bundle)) : previous.outboundHeaderPolicyHash;
        items[index] = { ...previous, enabled, outboundHeaderPolicyHash: hash };
      }
    } else if (change.type === 'import' && change.kind === 'plugin') {
      let item: Installed;
      const id = randomUUID();
      const bundle = 'plugin-' + id;
      if (change.directory) {
        const folder = this.testing ? resolve(this.root, 'plugin-package') :
          (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0];
        if (!folder) return false;
        const pack = readBundle(folder, false);
        if (pack.kind !== 'plugin') throw new Error('Invalid extension package');
        const hash = policyDigest(pack.files.get(extensionOutboundHeaderManifest));
        if (!await this.trust(win, [folder, pack.version ? pack.name + '@' + pack.version : pack.name,
          ...(pack.rows?.filter(row => row.enabled).map(row => row.name) ?? [pack.source]), pack.fingerprint].join('\n'))) return false;
        incoming = { name: bundle, files: pack.files };
        item = { id, enabled: true, source: pack.source, directory: true, kind: 'plugin', name: pack.name,
          description: pack.description, bundle, version: pack.version,
          bundleComponents: pack.rows?.map(({ id: componentId, name, enabled }) => ({ id: componentId, name, enabled })),
          configuration: previous && !pack.rows ? compatibleExtensionConfiguration(this.root, previous, pack.manifest) : undefined,
          outboundHeaderPolicyHash: hash };
      } else {
        const file = this.testing ? resolve(this.root, 'sample.mjs') :
          (await dialog.showOpenDialog(win, { properties: ['openFile'],
            filters: [{ name: 'Harness', extensions: ['mjs'] }] })).filePaths[0];
        if (!file) return false;
        const stat = statSync(file);
        if (!stat.isFile() || stat.size > 4194304) throw new Error('Invalid input size');
        const bytes = readFileSync(file);
        if (!new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()) throw new Error('Empty file');
        const fingerprint = 'SHA-256 ' + createHash('sha256').update(bytes).digest('hex').slice(0, 16);
        if (!await this.trust(win, [file, fingerprint].join('\n'))) return false;
        incoming = { name: bundle, files: new Map([['index.mjs', bytes]]) };
        item = { id, kind: 'plugin', name: basename(file, '.mjs'), description: '', source: 'index.mjs', bundle, enabled: true };
      }
      if (change.id !== undefined && !previous) throw new Error('Unknown extension');
      if (previous && previous.name !== item.name) throw new Error('Plugin package must keep its name');
      if (items.some(row => row.name === item.name && row.id !== change.id)) throw new Error('Already installed');
      if (previous) items[items.indexOf(previous)] = { ...item, id: previous.id, enabled: previous.enabled };
      else items.push(item);
    } else throw new Error('Invalid action');
    if (incoming) installBundle(this.root, incoming.name, incoming.files);
    try {
      await writeExtensionProfile(this.mcpProfilePath, items, (filename, content, current) =>
        writeDocument(filename, content, () => current() && (!previous || this.inventory().writable.has(previous.id))),
      before, change.type === 'configure' ? change.id : undefined);
    } catch (error) {
      if (incoming) this.retired.add(incoming.name);
      this.cleanup();
      throw error;
    }
    if (previous?.bundle && !items.some(item => item.bundle === previous.bundle)) this.retired.add(previous.bundle);
    return true;
  }
}
