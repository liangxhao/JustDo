import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { composeEntries } from '@deepseek-ai/dsh-app-boot';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { isMap, isSeq, parseDocument } from 'yaml';

import { parseDesktopProfilePatch } from './dsh-profile.js';
import type { Installed } from './store.js';

export const installedExtensionModule = 'cordis:installed-extension';

type WriteProfile = (filename: string, content: string, current: () => boolean) => Promise<void>;
type ExtensionConfig = Pick<Installed, 'name' | 'description' | 'source' | 'bundle' | 'version' | 'directory' |
  'bundleComponents' | 'configuration' | 'outboundHeaderPolicyHash'>;

function readProfileText(filename: string): string {
  try { return readFileSync(filename, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '[]\n';
  }
}

function configFor(item: ExtensionConfig): ExtensionConfig {
  const { name, description, source, bundle, version, directory, bundleComponents, configuration, outboundHeaderPolicyHash } = item;
  return { name, description, source, bundle, version, directory, configuration, outboundHeaderPolicyHash,
    bundleComponents: bundleComponents?.map(({ id, name, enabled }) => ({ id, name, enabled })) };
}

export function installedExtensionFromConfig(id: string, enabled: boolean, input: unknown): Installed {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid DSH extension configuration');
  const config = input as ExtensionConfig;
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(id) || typeof config.name !== 'string' || !config.name.trim() ||
      typeof config.description !== 'string' || typeof config.source !== 'string' || !config.source.trim())
    throw new Error('Invalid DSH extension configuration');
  if ([config.bundle, config.version, config.outboundHeaderPolicyHash].some(value => value !== undefined && typeof value !== 'string') ||
      (config.directory !== undefined && typeof config.directory !== 'boolean') ||
      (config.configuration !== undefined && (!config.configuration || typeof config.configuration !== 'object' || Array.isArray(config.configuration))) ||
      (config.bundleComponents !== undefined && (!Array.isArray(config.bundleComponents) || config.bundleComponents.some(component =>
        !component || typeof component.id !== 'string' || typeof component.name !== 'string' || typeof component.enabled !== 'boolean'))))
    throw new Error('Invalid DSH extension metadata');
  return { id, enabled, kind: 'plugin', ...configFor(config) };
}

function identity(item?: Installed) {
  return item && JSON.stringify([item.enabled, configFor(item)]);
}

function effectiveRows(text: string) {
  return composeEntries([parseDesktopProfilePatch(text)]);
}

export function readExtensionProfile(filename?: string): Installed[] {
  if (!filename) return [];
  return readExtensionEntries(effectiveRows(readProfileText(filename)));
}

export function readExtensionEntries(rows: ReturnType<typeof composeEntries>): Installed[] {
  return rows.flatMap(row => {
    if (row.name !== installedExtensionModule) return [];
    try { return [installedExtensionFromConfig(row.id, row.disabled !== true, row.config)]; }
    catch { return []; }
  });
}

/** Edit the native rows owned by the offline-extension importer without replacing another profile writer's changes. */
export async function writeExtensionProfile(filename: string, items: readonly Installed[], write: WriteProfile,
  expected?: readonly Installed[], configuredId?: string): Promise<void> {
  await mkdir(dirname(filename), { recursive: true });
  await withFileLock(join(dirname(filename), 'package.json'), async () => {
    const original = readProfileText(filename);
    const effective = new Map(effectiveRows(original).map(row => [row.id, row]));
    const stored = new Map([...effective.values()].filter(row => row.name === installedExtensionModule)
      .map(row => [row.id, installedExtensionFromConfig(row.id, row.disabled !== true, row.config)]));
    const before = expected ? new Map(expected.filter(item => item.kind === 'plugin').map(item => [item.id, item])) : stored;
    const after = new Map(items.filter(item => item.kind === 'plugin').map(item =>
      [item.id, installedExtensionFromConfig(item.id, item.enabled, configFor(item))]));
    const changes = new Map<string, Installed | undefined>();
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const previous = identity(before.get(id));
      const next = after.get(id);
      if (previous === identity(next)) continue;
      if (identity(stored.get(id)) !== previous || (effective.has(id) && !stored.has(id)))
        throw new Error('DSH extension configuration changed');
      changes.set(id, next);
    }
    if (!changes.size) return;

    const document = parseDocument(original, {
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
    });
    if (document.errors.length || !isSeq(document.contents)) throw new Error('Invalid DSH profile patch');
    const patches = document.contents;
    patches.flow = false;
    // Remove a deleted extension's declaration and its native overrides. Existing rows being edited retain their
    // declaration and edit the final patch, the same place the DSH plugin manager uses for its enable switch.
    const deleted = new Set([...changes].filter(([, item]) => !item).map(([id]) => id));
    const touched = new Set<string>();
    const overrides = new Map<string, unknown>();
    patches.items = patches.items.filter(patch => {
      if (!isMap(patch)) return true;
      const insert = patch.get('insert', true);
      if (isSeq(insert)) {
        const originalCount = insert.items.length;
        insert.items = insert.items.filter(node => {
          if (!isMap(node) || node.get('name') !== installedExtensionModule) return true;
          const id = node.get('id');
          if (typeof id !== 'string' || !changes.has(id)) return true;
          touched.add(id);
          if (deleted.has(id)) return false;
          overrides.set(id, node);
          return true;
        });
        if (originalCount > 0 && !insert.items.length) {
          patch.delete('insert');
          if (!patch.items.length) return false;
        }
      }
      const id = patch.get('id');
      if (typeof id === 'string' && effective.get(id)?.name === installedExtensionModule && changes.has(id)) {
        if (deleted.has(id)) return false;
        if (touched.has(id)) overrides.set(id, patch);
      }
      return true;
    });
    const inserted = [];
    for (const [id, item] of changes) {
      if (!stored.has(id) && item) {
        inserted.push({ id, name: installedExtensionModule, disabled: !item.enabled, config: configFor(item) });
        continue;
      }
      if (!touched.has(id)) throw new Error('DSH extension declaration changed');
      if (!item) continue;
      const target = overrides.get(id);
      if (!isMap(target)) throw new Error('DSH extension declaration changed');
      const prior = stored.get(id)!;
      if (prior.enabled !== item.enabled) target.set('disabled', !item.enabled);
      const config = configFor(item);
      if (JSON.stringify(configFor(prior)) !== JSON.stringify(config)) {
        const fields = { ...effective.get(id)?.config, ...config };
        target.set('config', document.createNode(Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))));
      }
    }
    if (inserted.length) document.setIn([patches.items.length], { insert: inserted });
    const content = String(document);
    const current = () => readProfileText(filename) === original;
    if (configuredId === undefined) {
      await write(filename, content, current);
      return;
    }
    const home = join(dirname(dirname(filename)), 'cordis.patch.yml');
    const profilePatches = parseDesktopProfilePatch(content);
    const candidate = after.get(configuredId);
    function applies() {
      const homePatches = parseDesktopProfilePatch(readProfileText(home));
      const rows = composeEntries([profilePatches, homePatches]).filter(row => row.id === configuredId);
      if (rows.length !== 1 || rows[0].name !== installedExtensionModule || !candidate) return false;
      const effective = installedExtensionFromConfig(candidate.id, candidate.enabled, rows[0].config);
      return identity(effective) === identity(candidate);
    }
    await withFileLock(home, () => write(filename, content, () => current() && applies()));
  });
}
