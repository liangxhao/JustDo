import { createRequire } from 'node:module';

import { expect, test, vi } from 'vitest';

const require = createRequire(import.meta.url);
const catalog = require('../../../../scripts/patches/v2026.12.10/009-offline-official-plugin-catalog.cjs').__testing;
const repair = require('../../../../scripts/patches/v2026.12.10/010-disable-configured-plugin-auto-install.cjs').__testing;

test('catalog reads stay offline and reject a stale or detached marker', async () => {
  const source = 'async function loadOfficialCatalog(){return loadConfiguredHostedOfficialExternalPluginCatalogEntries()}';
  const patched = catalog.transform(source, 'catalog.mjs');
  const load = new Function('loadConfiguredHostedOfficialExternalPluginCatalogEntries',
    patched + '\nreturn loadOfficialCatalog();');
  await expect(load((options: unknown) => options)).resolves.toEqual({ offline: true });
  expect(catalog.transform(patched, 'catalog.mjs')).toBe(patched);
  expect(() => catalog.transform(patched.replace(catalog.MARKER, 'JUSTDO_OFFLINE_OFFICIAL_PLUGIN_CATALOG_V1_0_0'),
    'catalog.mjs')).toThrow(/historical/);
  expect(() => catalog.transform(source + '/*' + catalog.MARKER + '*/', 'catalog.mjs')).toThrow(/partial/);
});

test('configured repair publishes the admitted baseline without scanning install candidates', async () => {
  const records = { existing: { source: 'npm' } };
  const baselineRecords = { updated: { source: 'path' } };
  const resolve = vi.fn(async () => ({ persistedRecords: records, records: {} }));
  const write = vi.fn();
  const lease = { databasePath: 'controlled', assertOwned: vi.fn() };
  const dependencies = {
    resolveConfiguredPluginInstallContext: resolve,
    resolvePluginInstallTransactionRequest: (params: object) => params,
    writePersistedInstalledPluginIndexInstallRecordsWithLease: write,
    readPersistedInstalledPluginIndex: async () => undefined,
  };
  const run = new Function(...Object.keys(dependencies),
    repair.replacementSource(true) + '\nreturn repairMissingPluginInstallsWithLease;')(...Object.values(dependencies));

  await expect(run({}, lease)).resolves.toEqual({ changes: [], warnings: [], records });
  await run({ baselineRecords, cohort: { deferRecordPublication: true } }, lease);
  expect(write).not.toHaveBeenCalled();
  const beforePersistentEffect = vi.fn();
  await run({ baselineRecords, beforePersistentEffect }, lease);
  expect(resolve).toHaveBeenCalledOnce();
  expect(beforePersistentEffect).toHaveBeenCalledBefore(lease.assertOwned);
  expect(lease.assertOwned).toHaveBeenCalledBefore(write);
  expect(write).toHaveBeenCalledWith(baselineRecords, expect.objectContaining({ lease }));
  lease.assertOwned.mockRejectedValueOnce(new Error('lost lease'));
  await expect(run({ baselineRecords }, lease)).rejects.toThrow('lost lease');
  expect(write).toHaveBeenCalledOnce();
});
