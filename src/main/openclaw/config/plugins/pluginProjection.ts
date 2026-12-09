import { type AgentRuntimeSettings } from '../../../../shared/agents/agentRuntimeSettings';
import {
  BrowserMode,
  type BrowserMode as BrowserModeValue,
} from '../../../../shared/browser/browser';
import { EXTERNAL_AGENT_CATALOG } from '../../../../shared/integrations/externalAgentCatalog';
import { type ExternalAgentSettings } from '../../../../shared/integrations/externalAgents';
import { normalizeOpenClawPluginPolicyId, OpenClawExtensionId } from '../../../../shared/plugins/nativeIds';
import { LOCAL_TTS_PROVIDER_ID } from '../../../../shared/speech/localTts';
import { t } from '../../../core/i18n';
import {
  buildBundledExtensionEntries,
  bundledOpenClawExtensions,
} from '../../../plugins/extensions';
import type { McpServerRecord } from '../../../plugins/mcp';
import { isRecord, ownsConfigInclude } from '../configShape';
import {
  inspectBundledPluginSources,
  isUserToggleableBundledPlugin,
  readPreinstalledPluginIds,
} from './extensionInventory';
import { buildManagedAcpxPluginEntry } from './mcpProjection';

export const RESERVED_PLUGIN_SLOT_VALUES = new Set(['legacy', 'none']);

export class LegacyPluginPromptPermissionError extends Error {}

/** Canonicalize the old persisted grant before applying the current plugin policy. */
export function migrateLegacyPluginPromptPermissions(config: Record<string, unknown>): Record<string, unknown> {
  const plugins = isRecord(config.plugins) ? config.plugins : undefined;
  if (!plugins || !isRecord(plugins.entries)) return config;

  const entries = { ...plugins.entries };
  let changed = false;
  for (const [id, entry] of Object.entries(plugins.entries)) {
    if (!isRecord(entry) || !isRecord(entry.hooks) || !Object.hasOwn(entry.hooks, 'allowPromptInjection')) {
      continue;
    }
    const pluginId = id.replace(/[\r\n]/g, ' ');
    if ([config, plugins, plugins.entries, entry, entry.hooks].some(ownsConfigInclude)) {
      throw new LegacyPluginPromptPermissionError(t('legacyPluginPromptPermissionIncluded', { pluginId }));
    }
    const { allowPromptInjection: previous, ...hooks } = entry.hooks;
    if (
      typeof previous !== 'boolean' ||
      (Object.hasOwn(hooks, 'allowPromptModification') && hooks.allowPromptModification !== previous)
    ) {
      throw new LegacyPluginPromptPermissionError(
        t('legacyPluginPromptPermissionInvalid', { pluginId }),
      );
    }
    entries[id] = { ...entry, hooks: { ...hooks, allowPromptModification: previous } };
    changed = true;
  }

  return changed ? { ...config, plugins: { ...plugins, entries } } : config;
}

export const removeUnavailableOpenClawPluginRegistrations = (
  plugins: Record<string, unknown>,
  availableExtensionIds: readonly string[],
): Record<string, unknown> => {
  const availableIds = new Set(availableExtensionIds);
  // Keep policy keys for mixed-case manifests without admitting alternate keys
  // for canonical IDs whose entries are managed separately below.
  const mixedCasePolicyIds = new Set(availableExtensionIds
    .map(normalizeOpenClawPluginPolicyId)
    .filter(id => !availableIds.has(id)));
  const isAvailablePolicyId = (id: string) =>
    availableIds.has(id) || mixedCasePolicyIds.has(normalizeOpenClawPluginPolicyId(id));
  const filterRegistrationRecord = (
    value: unknown,
    isAvailable: (id: string) => boolean,
  ): Record<string, unknown> | undefined => {
    if (!isRecord(value)) return undefined;
    const filtered = Object.fromEntries(
      Object.entries(value).filter(([extensionId]) => isAvailable(extensionId)),
    );
    return Object.keys(filtered).length > 0 ? filtered : undefined;
  };
  const filterRegistrationList = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const filtered = [
      ...new Set(
        value.filter(
          (extensionId): extensionId is string =>
            typeof extensionId === 'string' && isAvailablePolicyId(extensionId),
        ),
      ),
    ];
    return filtered.length > 0 ? filtered : undefined;
  };

  const entries = filterRegistrationRecord(plugins.entries, isAvailablePolicyId);
  const installs = filterRegistrationRecord(plugins.installs, id => availableIds.has(id));
  const allow = filterRegistrationList(plugins.allow);
  const deny = filterRegistrationList(plugins.deny);
  const slots = isRecord(plugins.slots)
    ? Object.fromEntries(
        Object.entries(plugins.slots).filter(([, extensionId]) =>
          typeof extensionId !== 'string'
            ? true
            : RESERVED_PLUGIN_SLOT_VALUES.has(extensionId) || availableIds.has(extensionId),
        ),
      )
    : undefined;
  const cleaned = { ...plugins };
  for (const key of ['entries', 'installs', 'allow', 'deny', 'slots']) delete cleaned[key];
  if (entries) cleaned.entries = entries;
  if (installs) cleaned.installs = installs;
  if (allow) cleaned.allow = allow;
  if (deny) cleaned.deny = deny;
  if (slots && Object.keys(slots).length > 0) cleaned.slots = slots;
  return cleaned;
};

const APPLICATION_CAPABILITY_PLUGIN_IDS = [
  OpenClawExtensionId.OPENAI,
  OpenClawExtensionId.CODE_MODE_QUICKJS,
] as const;

export const mergeOpenClawPluginConfig = (
  existingPlugins: Record<string, unknown>,
  managedEntries: Record<string, unknown>,
  trustedInstalledExtensionIds: string[] = [],
  availableExtensionIds: readonly string[] | null = null,
  appProjectionIds: readonly string[] = [],
): Record<string, unknown> => {
  const retainedRegistrationIds = new Set<string>();
  for (const field of ['entries', 'installs'] as const) {
    const registrations = isRecord(existingPlugins[field]) ? existingPlugins[field] : {};
    for (const extensionId of Object.keys(registrations)) {
      retainedRegistrationIds.add(extensionId);
    }
  }
  for (const field of ['allow', 'deny'] as const) {
    const registrations = Array.isArray(existingPlugins[field]) ? existingPlugins[field] : [];
    for (const extensionId of registrations) {
      if (typeof extensionId === 'string') {
        retainedRegistrationIds.add(extensionId);
      }
    }
  }
  const slots = isRecord(existingPlugins.slots) ? existingPlugins.slots : {};
  for (const extensionId of Object.values(slots)) {
    if (typeof extensionId === 'string' && !RESERVED_PLUGIN_SLOT_VALUES.has(extensionId)) {
      retainedRegistrationIds.add(extensionId);
    }
  }
  const existingRegistrations = removeUnavailableOpenClawPluginRegistrations(existingPlugins, [
    ...retainedRegistrationIds,
  ]);
  const managedIds = Object.keys(managedEntries);
  const sourcePlugins = availableExtensionIds
    ? removeUnavailableOpenClawPluginRegistrations(existingRegistrations, [
        ...availableExtensionIds,
        ...trustedInstalledExtensionIds,
        ...managedIds,
      ])
    : existingRegistrations;
  const mergedEntries = Object.fromEntries(
    Object.entries({
      ...(isRecord(sourcePlugins.entries) ? sourcePlugins.entries : {}),
      ...managedEntries,
    }).map(([pluginId, value]) => {
      if (APPLICATION_CAPABILITY_PLUGIN_IDS.some(id => id === pluginId) && isRecord(value)) {
        const previous = isRecord(sourcePlugins.entries) ? sourcePlugins.entries[pluginId] : null;
        if (isRecord(previous)) value = { ...previous, ...value };
      }
      if (
        pluginId === OpenClawExtensionId.RUNTIME_SERVICES &&
        Object.prototype.hasOwnProperty.call(managedEntries, pluginId) &&
        isRecord(value)
      ) {
        const previous = isRecord(sourcePlugins.entries) ? sourcePlugins.entries[pluginId] : null;
        value = {
          ...(isRecord(previous) ? previous : {}),
          ...value,
          hooks: {
            ...(isRecord(previous) && isRecord(previous.hooks) ? previous.hooks : {}),
            ...(isRecord(value.hooks) ? value.hooks : {}),
            allowConversationAccess: true,
          },
        };
      }
      // Refresh application-owned paths and admission data without changing user toggles.
      if (
        (pluginId === OpenClawExtensionId.STT_LOCAL_CLI ||
          pluginId === LOCAL_TTS_PROVIDER_ID ||
          appProjectionIds.includes(pluginId)) &&
        isRecord(value)
      ) {
        const previous = isRecord(sourcePlugins.entries) ? sourcePlugins.entries[pluginId] : null;
        if (
          (pluginId === OpenClawExtensionId.STT_LOCAL_CLI || pluginId === LOCAL_TTS_PROVIDER_ID) &&
          isRecord(previous)
        ) {
          // Settings may refresh parameters, but only the extension page owns enablement.
          value = {
            ...previous,
            ...value,
            ...(typeof previous.enabled === 'boolean' ? { enabled: previous.enabled } : {}),
          };
        }
        if (appProjectionIds.includes(pluginId) && isRecord(previous) && isRecord(value)) {
          value = {
            ...previous,
            ...value,
            config: {
              ...(isRecord(previous.config) ? previous.config : {}),
              ...(isRecord(value.config) ? value.config : {}),
            },
          };
        }
        if (
          appProjectionIds.includes(pluginId) &&
          isRecord(previous) &&
          typeof previous.enabled === 'boolean' &&
          isRecord(value)
        )
          value = { ...value, enabled: previous.enabled };
        if (isRecord(previous) && previous.enabled === false && isRecord(value))
          value = { ...value, enabled: false };
      }
      if (!isRecord(value) || value.enabled !== false || !isRecord(value.config)) {
        return [pluginId, value];
      }
      if (Object.keys(value.config).length > 0) return [pluginId, value];

      // OpenClaw warns when a disabled plugin has a config property, even when
      // schema normalization left only an empty object behind. Drop that inert
      // residue while retaining user-owned non-empty config and sibling fields.
      const cleanedEntry = { ...value };
      delete cleanedEntry.config;
      return [pluginId, cleanedEntry];
    }),
  );
  const trustedIds = [
    ...new Set(trustedInstalledExtensionIds.map(id => id.trim()).filter(Boolean)),
  ];
  if (Object.keys(mergedEntries).length === 0 && trustedIds.length === 0) return sourcePlugins;

  const existingAllow = Array.isArray(sourcePlugins.allow)
    ? sourcePlugins.allow.filter((value): value is string => typeof value === 'string')
    : Array.isArray(existingPlugins.allow)
      ? []
      : null;
  const shouldPinInstalledExtensions = trustedIds.length > 0;
  const projectedAllow = existingAllow
    ? [...new Set([...existingAllow, ...trustedIds, ...managedIds])]
    : shouldPinInstalledExtensions
      ? [...new Set([...trustedIds, ...managedIds])]
      : null;
  // Refreshing local speech parameters must not admit a plugin excluded by
  // an existing restrictive allowlist. Extension-page enablement owns that change.
  const allow = existingAllow?.length
    ? projectedAllow?.filter(
        id =>
          (id !== OpenClawExtensionId.STT_LOCAL_CLI && id !== LOCAL_TTS_PROVIDER_ID) ||
          existingAllow.includes(id),
      )
    : projectedAllow;
  const requiredCapabilityIds = new Set<string>(
    APPLICATION_CAPABILITY_PLUGIN_IDS.filter(id => {
      const entry = managedEntries[id];
      return isRecord(entry) && entry.enabled === true;
    }),
  );
  return {
    ...sourcePlugins,
    ...(managedIds.length > 0 ? { enabled: true } : {}),
    ...(allow ? { allow } : {}),
    ...(Array.isArray(sourcePlugins.deny)
      ? { deny: sourcePlugins.deny.filter(id => !requiredCapabilityIds.has(id)) }
      : {}),
    entries: mergedEntries,
  };
};

export const applyDefaultOpenClawPluginEntries = (
  existingPlugins: Record<string, unknown>,
  defaultEntries: Record<string, unknown>,
): Record<string, unknown> => {
  if (Object.keys(defaultEntries).length === 0) return existingPlugins;
  const existingEntries = isRecord(existingPlugins.entries) ? existingPlugins.entries : {};
  return {
    ...existingPlugins,
    entries: {
      ...defaultEntries,
      ...existingEntries,
    },
  };
};

export const mergeOpenClawSkillConfig = (
  existingSkills: Record<string, unknown>,
  managedSkills: Record<string, unknown>,
): Record<string, unknown> => {
  const mergedSkills = { ...existingSkills, ...managedSkills };
  for (const key of ['load', 'entries', 'limits']) {
    if (isRecord(existingSkills[key]) && isRecord(managedSkills[key])) {
      mergedSkills[key] = {
        ...existingSkills[key],
        ...managedSkills[key],
      };
    }
  }
  return mergedSkills;
};

/** Project Workshop settings to the native plugin before the app publishes its authored config. */
export const projectManagedSkillWorkshopConfig = (
  config: Record<string, unknown>,
  isAvailable: (id: string) => boolean,
): Record<string, unknown> => {
  const id = OpenClawExtensionId.SKILL_WORKSHOP;
  if (!isAvailable(id)) return config;

  const skills = isRecord(config.skills) ? { ...config.skills } : {};
  const legacy = isRecord(skills.workshop) ? skills.workshop : {};
  const legacyAutonomous = isRecord(legacy.autonomous) ? legacy.autonomous : {};
  delete skills.workshop;

  const meta = isRecord(config.meta) ? config.meta : {};
  const migrations = isRecord(meta.migrations) ? meta.migrations : {};
  const currentPolicy = migrations.skillWorkshopPlugin === true;
  const plugins = isRecord(config.plugins) ? config.plugins : {};
  const isWorkshopId = (value: unknown) =>
    typeof value === 'string' && normalizeOpenClawPluginPolicyId(value) === id;
  const entries = isRecord(plugins.entries) ? { ...plugins.entries } : {};
  // Native Doctor drops policy written while Workshop lived in core and accepts it after this marker.
  if (!currentPolicy) Object.keys(entries).filter(isWorkshopId).forEach(key => delete entries[key]);
  const entryId = Object.keys(entries).find(isWorkshopId) ?? id;
  const entry = isRecord(entries[entryId]) ? entries[entryId] : {};
  const previous = isRecord(entry.config) ? entry.config : {};
  const autonomous = isRecord(previous.autonomous) ? previous.autonomous : {};
  const mode = legacyAutonomous.mode ??
    (typeof legacyAutonomous.enabled === 'boolean' ? (legacyAutonomous.enabled ? 'propose' : 'off') : 'off');
  entries[entryId] = {
    ...entry,
    config: {
      ...(legacy.maxSkillBytes !== undefined ? { maxSkillBytes: legacy.maxSkillBytes } : {}),
      ...previous,
      autonomous: {
        ...(legacyAutonomous.channelNotices !== undefined
          ? { channelNotices: legacyAutonomous.channelNotices } : {}),
        mode,
        ...autonomous,
      },
    },
  };
  return {
    ...config,
    ...(isRecord(config.skills) ? { skills } : {}),
    plugins: {
      ...plugins,
      ...(!currentPolicy && Array.isArray(plugins.allow) && plugins.allow.length > 0 && !plugins.allow.some(isWorkshopId)
        ? { allow: [...plugins.allow, id] } : {}),
      ...(!currentPolicy && Array.isArray(plugins.deny)
        ? { deny: plugins.deny.filter(value => !isWorkshopId(value)) } : {}),
      entries,
    },
    meta: { ...meta, migrations: { ...migrations, skillWorkshopPlugin: true } },
  };
};

export const buildDefaultOpenClawPluginEntries = (
  isAvailable: (id: string) => boolean = inspectBundledPluginSources().isBundledAvailable,
  appPolicies: Record<string, { defaultEnabled: boolean; userToggleable: boolean }> = {},
): Record<string, unknown> =>
  Object.fromEntries(
    [
      ...Object.entries(appPolicies).map(([id, policy]) => [id, policy.defaultEnabled] as const),
      ...([
        [OpenClawExtensionId.WORKBOARD, false],
        [OpenClawExtensionId.SMART_CANVAS, true],
        // Native desktop control requires explicit opt-in, preserved across syncs.
        [OpenClawExtensionId.CUA_COMPUTER, false],
        [OpenClawExtensionId.TYPESAFE, false],
        // The prepared agent runtime rejects a selected memory plugin omitted from
        // an explicit allowlist, even if Gateway startup already loaded its service.
        [OpenClawExtensionId.MEMORY_CORE, true],
      ] as const),
    ]
      .filter(([id]) => isAvailable(id))
      .map(([id, enabled]) => [id, { enabled }]),
  );

/** Keep required adapters available; feature settings control their actual use. */
export const buildManagedCapabilityPluginEntries = (
  isAvailable: (id: string) => boolean = inspectBundledPluginSources().isBundledAvailable,
): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    APPLICATION_CAPABILITY_PLUGIN_IDS.filter(isAvailable).map(id => [id, { enabled: true }]),
  );
export const listManagedOpenClawPluginIds = (
  appPolicies: Record<string, { defaultEnabled: boolean; userToggleable: boolean }> = {},
): string[] => {
  const { isBundledAvailable } = inspectBundledPluginSources();
  return [
    ...new Set([
      ...(isBundledAvailable(OpenClawExtensionId.BROWSER) ? [OpenClawExtensionId.BROWSER] : []),
      ...(isBundledAvailable(OpenClawExtensionId.CUA_COMPUTER)
        ? [OpenClawExtensionId.CUA_COMPUTER]
        : []),
      ...Object.keys(buildManagedCapabilityPluginEntries(isBundledAvailable)),
      ...readPreinstalledPluginIds().filter(
        id => !isUserToggleableBundledPlugin(id, appPolicies) && isBundledAvailable(id),
      ),
      ...bundledOpenClawExtensions
        .filter(
          extension =>
            !isUserToggleableBundledPlugin(extension.id, appPolicies) &&
            isBundledAvailable(extension.id),
        )
        .map(extension => extension.id),
    ]),
  ];
};

export const buildManagedBundledExtensionEntries = (
  agentRuntimeSettings: AgentRuntimeSettings,
  browserMode: BrowserModeValue,
  externalAgentSettings: ExternalAgentSettings,
  mcpServers: readonly McpServerRecord[],
  windowsSandboxEnabled: boolean,
  sandboxNetworkEnabled: boolean,
  isAvailable: (id: string) => boolean,
): Record<string, Record<string, unknown>> => {
  const embeddedBrowserEnabled = browserMode === BrowserMode.Embedded;
  return {
    [OpenClawExtensionId.BROWSER]: { enabled: !embeddedBrowserEnabled },
    ...buildManagedCapabilityPluginEntries(isAvailable),
    ...buildBundledExtensionEntries(
      isAvailable,
      agentRuntimeSettings.automation.approvalTimeoutMinutes,
      windowsSandboxEnabled,
      sandboxNetworkEnabled,
    ),
    ...(isAvailable(OpenClawExtensionId.EMBEDDED_BROWSER)
      ? {
          [OpenClawExtensionId.EMBEDDED_BROWSER]: { enabled: embeddedBrowserEnabled },
        }
      : {}),
    ...(isAvailable(OpenClawExtensionId.ACPX)
      ? {
          [OpenClawExtensionId.ACPX]: buildManagedAcpxPluginEntry(
            externalAgentSettings,
            EXTERNAL_AGENT_CATALOG,
            mcpServers,
          ),
        }
      : {}),
    ...(isAvailable(OpenClawExtensionId.ASK_USER_QUESTION)
      ? {
          [OpenClawExtensionId.ASK_USER_QUESTION]: {
            enabled: true,
            config: {
              timeoutMinutes: agentRuntimeSettings.askUserQuestion.timeoutMinutes,
            },
          },
        }
      : {}),
  };
};
