import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Context, FiberState } from '@deepseek-ai/cordis';
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include';
import { EntryTree, Loader, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import {
  auditStartupEntries, composeEntries, createRuntimeResolution, initProfile, loadProfileDirectory, mountRootInclude, PluginPackages,
  PROFILE_PATCH_FILENAME, readProfilePatches, type ProfileContext, type ProfilePnpmInvocation,
} from '@deepseek-ai/dsh-app-boot';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import ConfigEditor from '@deepseek-ai/dsh-config-editor';
import PluginManager from '@deepseek-ai/dsh-plugin-manager';
import Settings from '@deepseek-ai/dsh-settings';
import { isSeq, parseDocument } from 'yaml';

import type { CatalogPlugin } from './catalog.js';

const mcpServerModule = '@deepseek-ai/dsh-mcp-manager/server';
const activeFiber = 2 satisfies FiberState.ACTIVE;
const profileRootPrefix = 'include' + EntryTree.sep;
const mcpBridgeUrl = 'data:text/javascript,' + encodeURIComponent(`
  const configurations = new WeakMap();
  export function apply(scope, config) {
    configurations.set(scope, config);
    return () => configurations.delete(scope);
  }
  export function configuration(scope) { return configurations.get(scope); }
`);

export interface PluginProfileOptions {
  name: string;
  home: string;
  directory: string;
  installAnchor: string;
  builtins?: Record<string, CatalogPlugin>;
  defaultEntries?: readonly EntryOptions[];
  delegateMcpServers?: boolean;
  packageManager?: ProfilePnpmInvocation;
}

function entryIds(entries: readonly EntryOptions[]): string[] {
  return entries.flatMap(entry => [entry.id, ...(entry.group && Array.isArray(entry.config) ? entryIds(entry.config) : [])]);
}

async function seedProfile(profile: ProfileContext, loaded: ReturnType<typeof loadProfileDirectory>, defaults: readonly EntryOptions[]) {
  const present = new Set(entryIds(composeEntries([readProfilePatches('dsh', profile, loaded)])));
  const additions = defaults.filter(entry => !present.has(entry.id));
  if (!additions.length) return loaded;
  const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }] };
  const document = parseDocument(await readFile(profile.patchPath, 'utf8'), yamlOptions);
  if (document.errors[0]) throw document.errors[0];
  if (!isSeq(document.contents)) throw new Error(`Patch ${profile.patchPath} must be a YAML sequence`);
  const inserted = parseDocument(stringifyEntryYaml([{ insert: additions }]), yamlOptions);
  if (!isSeq(inserted.contents)) throw new Error('Default plugin rows did not produce a native patch sequence');
  document.contents.flow = false;
  document.contents.items.unshift(...inserted.contents.items);
  await writeFileAtomic(profile.patchPath, String(document), { mode: 0o600 });
  return loadProfileDirectory('dsh', profile.dir, profile.installAnchor);
}

export async function mountPluginProfile(ctx: Context, options: PluginProfileOptions) {
  const { name, home, directory: dir, installAnchor, builtins, defaultEntries = [], delegateMcpServers, packageManager } = options;
  mkdirSync(dir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const rootConfig = join(dir, 'cordis.yml');
  const { profile, loaded } = await withFileLock(join(dir, 'package.json'), () =>
    withFileLock(join(home, PROFILE_PATCH_FILENAME), async () => {
      initProfile(dir, []);
      try {
        writeFileSync(rootConfig, '[]\n', { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const initial = loadProfileDirectory('dsh', dir, installAnchor);
      const profile: ProfileContext = {
        name, dir, home, installAnchor, packageManager, cwd: process.cwd(), patchPath: join(dir, PROFILE_PATCH_FILENAME),
        startedBundles: initial.layers.map(layer => layer.packageName), overlayPaths: [],
        telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      };
      return { profile, loaded: defaultEntries.length ? await seedProfile(profile, initial, defaultEntries) : initial };
    }));
  ctx.provide('profileContext', profile);
  if (!ctx.get('loader')) await ctx.plugin(Loader);
  Object.assign(ctx.loader.builtins, builtins);
  await ctx.plugin(PluginPackages, { resolution: await createRuntimeResolution({ installAnchor, home, profile: loaded }) });
  await ctx.plugin(ConfigEditor);
  await ctx.plugin(Settings);
  await ctx.plugin(PluginManager);
  const mcpBridge = delegateMcpServers ? await import(mcpBridgeUrl) as { configuration(scope: Context): unknown } : undefined;
  if (mcpBridge) {
    // The desktop's MCP App bridge already owns these native server rows' connections and permissions.
    const profileBase = new URL('.', pathToFileURL(rootConfig)).href;
    const packageAnchor = pathToFileURL(installAnchor).href;
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        return specifier === mcpServerModule &&
          (context.parentURL === profileBase || context.parentURL === packageAnchor)
          ? { url: mcpBridgeUrl, format: 'module', shortCircuit: true }
          : next(specifier, context);
      },
    });
    ctx.effect(() => () => hooks.deregister(), 'desktop.native-mcp-row-delegation');
  }
  await mountRootInclude(ctx, rootConfig, readProfilePatches('dsh', profile, loaded));
  await ctx.loader.await();
  await auditStartupEntries(ctx, 'dsh', () => console.warn('[Plugins] One or more optional profile entries did not activate'));
  return {
    delegatedMcpEntries(): EntryOptions[] {
      if (!mcpBridge) return [];
      return [...ctx.loader.entries()].flatMap(entry => {
        if (entry.options.name !== mcpServerModule || entry.moduleNamespace !== mcpBridge ||
            entry.disabled || entry.fiber?.state !== activeFiber) return [];
        const id = entry.id.startsWith(profileRootPrefix) ? entry.id.slice(profileRootPrefix.length) : entry.id;
        return [{ id, name: mcpServerModule, config: mcpBridge.configuration(entry.fiber.ctx) }];
      });
    },
  };
}
