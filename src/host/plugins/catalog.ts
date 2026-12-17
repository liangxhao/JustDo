import { dirname } from 'node:path';
import type { Context, Plugin } from '@deepseek-ai/cordis';
import type { Entry, EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { readPluginMeta, resolvePluginResource } from '@deepseek-ai/dsh-app-boot';
import { pluginEntryId, readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory';
import type { PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest';
import type { PluginCatalogEntry } from '../../shared/plugins/catalog.js';

export type CatalogPlugin = Plugin & {
  meta?: PluginLocalizedMeta;
  assets?: string;
  mcpApp?: true;
  needsWorkspace?: boolean;
};

/** Register an application adapter as a real Cordis Loader entry. */
export async function mountExtension<T>(ctx: Context, id: string, module: string, enabled: boolean,
  activate: (scope: Context) => T | Promise<T>, inject: string[] = [],
  presentation?: PluginLocalizedMeta & { needsWorkspace?: boolean }): Promise<T | undefined> {
  let result: T | undefined;
  const { needsWorkspace, ...meta } = presentation ?? {};
  const adapter = {
    name: id,
    inject,
    meta: presentation && meta,
    needsWorkspace,
    async apply(scope: Context) { result = await activate(scope); },
  };
  ctx.loader.builtins[module] = adapter;
  const entryId = await ctx.loader.create({ id, name: 'cordis:' + module, disabled: !enabled } as EntryOptions);
  await ctx.loader.resolve(entryId)?.fiber?.await();
  return result;
}

export async function readExtensionCatalog(ctx: Context): Promise<PluginCatalogEntry[]> {
  const manager = ctx.get('pluginManager');
  const inventory = manager ? await manager.listPlugins() : (await readPluginInventory(ctx, readPluginMeta)).entries;
  const loaderEntries = new Map([...ctx.loader.entries()].map(entry => [entry.id, entry]));
  return inventory.flatMap(row => {
    const { entryId, moduleName, enabled, fiberPhase } = row;
    if (!showCatalogEntry(entryId, moduleName)) return [];
    const entry = loaderEntries.get(entryId);
    const base = entry?.parent.tree.ctx.baseUrl;
    const module = moduleName.replace(/^cordis:/, '');
    const adapter = module === moduleName ? undefined : ctx.loader.builtins[module] as CatalogPlugin | undefined;
    const meta = { ...(row.meta ?? (base ? readPluginMeta(module, base) : undefined)), ...adapter?.meta };
    return [{ entryId, moduleName, enabled, fiberPhase: adapter?.needsWorkspace ? null : fiberPhase,
      meta: { title: meta.title, description: meta.description, icon: meta.icon },
      ...(adapter?.needsWorkspace && { needsWorkspace: true as const }),
      ...('patchId' in row && !!row.patchId && { editable: true as const }),
      ...(entry && pluginFolder(ctx, entry) && { hasFolder: true as const }),
      ...(adapter?.mcpApp === true && { mcpApp: true as const }) }];
  });
}

function showCatalogEntry(entryId: string, moduleName: string) {
  return !(entryId === 'include' && moduleName === 'cordis:include') &&
    moduleName !== 'cordis:installed-extension' && moduleName !== '@deepseek-ai/dsh-mcp-manager/server';
}

export async function setCatalogEntryEnabled(ctx: Context, entryId: string, enabled: boolean) {
  const manager = ctx.get('pluginManager');
  if (!manager) return false;
  const row = (await manager.listPlugins()).find(entry => entry.entryId === entryId);
  if (!row || !showCatalogEntry(row.entryId, row.moduleName) || !('patchId' in row) || !row.patchId) return false;
  const result = await manager.setPluginEnabled(pluginEntryId(entryId), enabled);
  return result.application === 'applied' || result.application === 'restart-required';
}

export function extensionFolder(ctx: Context, entryId: string) {
  const entry = [...ctx.loader.entries()].find(candidate => candidate.id === entryId);
  return entry && pluginFolder(ctx, entry);
}

function pluginFolder(ctx: Context, entry: Entry) {
  const base = entry.parent.tree.ctx.baseUrl;
  if (!base || entry.options.group) return;
  const specifier = entry.options.name.replace(/^cordis:/, '');
  const assets = ctx.loader.builtins[specifier]?.assets as string | undefined;
  if (assets) return assets;
  if (!specifier.startsWith('@deepseek-ai/')) return;
  try { return dirname(resolvePluginResource(specifier + '/package.json', base)); }
  catch { return; }
}
