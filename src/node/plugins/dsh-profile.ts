import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { applyEntryPatches, entryYamlErrorPosition, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include';
import { composeEntries, loadOptionalPatches, PROFILE_PATCH_FILENAME, readBundlePatches, readProfilePatches,
  resolveTelemetryPatch, type ProfileContext } from '@deepseek-ai/dsh-app-boot';

export function parseDesktopProfilePatch(source: string): PatchOptions[] {
  let patches: unknown;
  try { patches = parseEntryYaml(source); }
  catch (error) {
    const point = entryYamlErrorPosition(error);
    // eslint-disable-next-line preserve-caught-error -- YAML errors retain the source, including credential values.
    throw new Error(point ? `Invalid Harness plugin profile at line ${point.line}, column ${point.column}` :
      'Invalid Harness plugin profile');
  }
  if (!Array.isArray(patches) || patches.some(patch => !patch || typeof patch !== 'object' || Array.isArray(patch)))
    throw new Error('Invalid Harness plugin profile');
  return patches;
}

function readProfileLayers<T>(read: () => T): T {
  try { return read(); }
  catch {
    // Upstream patch-parse errors may include source lines with literal authentication data.
    throw new Error('Could not read the Harness plugin profile patches or bundle metadata');
  }
}

function desktopProfile(directory: string, installAnchor: string): ProfileContext {
  return {
    name: 'desktop', dir: directory, home: dirname(directory), patchPath: join(directory, PROFILE_PATCH_FILENAME),
    installAnchor, cwd: directory, startedBundles: [], overlayPaths: [], telemetryDisabledEnv: '1',
  };
}

function isInitialized(profile: ProfileContext) {
  return existsSync(join(profile.dir, 'package.json'));
}

/** Use Harness' effective profile composition, including bundle and shared home overrides. */
export function readDesktopProfileEntries(directory: string, installAnchor: string) {
  const profile = desktopProfile(directory, installAnchor);
  return readProfileLayers(() => {
    if (!isInitialized(profile)) {
      // Before the first Host start, the profile has no selected bundles yet.
      return composeEntries([
        loadOptionalPatches('dsh', profile.patchPath) ?? [],
        loadOptionalPatches('dsh', join(profile.home, PROFILE_PATCH_FILENAME)) ?? [],
      ]);
    }
    return composeEntries([readProfilePatches('dsh', profile)]);
  });
}

/** Desktop can edit its own top-level rows unless a higher layer owns an override. */
export function readDesktopProfileInventory(directory: string, installAnchor: string) {
  const profile = desktopProfile(directory, installAnchor);
  const [bundles, local, home] = readProfileLayers(() => [
    isInitialized(profile) ? readBundlePatches('dsh', profile) : [],
    loadOptionalPatches('dsh', profile.patchPath) ?? [],
    loadOptionalPatches('dsh', join(profile.home, PROFILE_PATCH_FILENAME)) ?? [],
  ]);
  const patches = [...bundles, ...local, ...home];
  const { data: rows, index } = applyEntryPatches([], patches);
  const homeStart = bundles.length + local.length;
  const writable = new Set(rows.filter(row => {
    const owner = index.entry(row.id);
    if (owner.type !== 'embedded' || owner.key !== 'insert' || owner.index < bundles.length || owner.index >= homeStart ||
        patches[owner.index].id) return false;
    return Object.keys(row).every(key => {
      const field = index.key(row.id, key);
      return field.type !== 'patch' || field.index < homeStart;
    });
  }).map(row => row.id));
  const telemetry = resolveTelemetryPatch(profile.telemetryDisabledEnv, rows.some(row => row.id === 'session-telemetry-otel'));
  if (telemetry) return { rows: applyEntryPatches([], [...patches, telemetry]).data, writable };
  return { rows, writable };
}
