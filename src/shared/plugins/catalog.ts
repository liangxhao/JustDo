import type { PluginInfo } from '@deepseek-ai/dsh-plugin-manager';

export const PluginCatalogChannel = 'plugins:catalog';

export type PluginCatalogEntry = Pick<PluginInfo, 'entryId' | 'moduleName' | 'enabled' | 'fiberPhase' | 'meta'> & {
  editable?: true;
  hasFolder?: true;
  mcpApp?: true;
  needsWorkspace?: true;
};

export type PluginCatalogAction = { type: 'list' } | { type: 'setEnabled'; entryId: string; enabled: boolean };
export type PluginCatalogHostAction = PluginCatalogAction | { type: 'folder'; entryId: string };
