import { randomUUID } from 'node:crypto';

import fs from 'fs';
import JSON5 from 'json5';
import os from 'os';
import path from 'path';
import * as tar from 'tar';

import { APP_PLUGIN_MANIFEST } from '../../../../plugins/sdk/app-plugin-sdk/contracts';
import { assertPluginDataId } from '../../../../plugins/sdk/app-plugin-sdk/data';
import { redactLogText } from '../../../shared/diagnostics/redaction';
import {
  type ExtensionDataInfoResult,
  type ExtensionDeleteResult,
  type ExtensionImportResult,
  type ExtensionImportStage,
  type ExtensionInstallProgress,
  type ExtensionSetEnabledResult,
  ExtensionState,
  type InstalledOpenClawExtension,
  type OpenClawExtensionConfigurationField,
} from '../../../shared/plugins/extensions';
import { normalizeOpenClawPluginPolicyId, OpenClawExtensionId } from '../../../shared/plugins/nativeIds';
import {
  PluginOperationStage,
  toPluginOperationStage,
} from '../../../shared/plugins/pluginOperation';
import {
  type ManagedDirectoryFailure,
  managedDirectoryFailure,
  managedDirectoryFailureFromMessage,
  ManagedDirectoryOperationCoordinator,
  managedDirectorySuccess,
} from '../../core/filesystem/managedDirectoryOperations';
import { extractZipSafely } from '../../core/filesystem/safeZipExtractor';
import { t } from '../../core/i18n';
import type { EffectiveOutboundHeaderPolicySnapshot } from '../../core/network/outboundHeaderPolicyService';
import type { GatewayClientLike } from '../../engine/gateway/types';
import type { GatewayRequestOptions } from '../../engine/types';
import { ownsConfigInclude } from '../../openclaw/config/configShape';
import { restrictCredentialFile } from '../../openclaw/config/models/providerSecretFile';
import type { OpenClawConfigMutationContext } from '../../openclaw/config/openclawConfigSyncService';
import { requireOpenClawCliExecutable } from '../../openclaw/runtime/launch/cliNodeRuntime';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import { hasNativeMcpDataProjection, hasPackageMcpSuspension } from '../data/nativeMcpData';
import {
  inspectPluginData,
  preparePluginDataRemoval,
  removePluginData,
} from '../data/pluginDataService';
import { sanitizeInstallationFailureReason } from '../installation/installationFailureReason';
import {
  type CommandOptions,
  type CommandResult,
  runExtensionCommand as runCommand,
} from './extensionCommand';
import {
  deleteNestedValue,
  getNestedValue,
  getTextConfigurationFields,
  isSafeConfigPath,
  isValidTextConfigurationValue,
  setNestedValue,
} from './extensionConfigurationFields';
import { assertNativeExtensionDirectory } from './extensionConversion';
import {
  captureExtensionFileLockTarget,
  type ExtensionFileLockTarget,
  isExtensionFileLockTargetCurrent,
} from './extensionFileLocks';
import {
  prepareExtensionInstallArchive,
  prepareExtensionInstallSource,
} from './extensionInstallSource';
import { installExtensionPackage, removeExtensionPackage } from './extensionMutation';
import type { ExtensionNetworkPolicyInspection } from './extensionNetworkPolicyManifest';
import {
  type ApplyExtensionPackageMutation,
  ExtensionPackageLifecycleMode,
} from './extensionPackageLifecycle';
import {
  type ExtensionPackageOwnership,
  readExtensionArtifactPluginIds,
  readExtensionPackageOwnership,
} from './extensionPackageOwnership';
import { isExtensionSecretReferenceField, saveExtensionSecrets } from './extensionSecretFile';
import {
  hasNativePluginMutationOutcome,
  isNativePluginAdmissionBusy,
  NATIVE_PLUGIN_RUNTIME_MUTATION_TIMEOUT_MS,
  type NativePluginAdmissionProgress,
  type NativePluginMutationMethod,
  requestNativePluginMutation,
} from './nativePluginMutation';

const OPENCLAW_PLUGIN_MANIFEST = 'openclaw.plugin.json';
const PLUGIN_RUNTIME_SERVICE_FAILED = 'service-failed';
const AGENT_PLUGIN_MANIFEST_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const SUPPORTED_ARCHIVE_EXTENSIONS = ['.zip', '.tar', '.tar.gz', '.tgz'];
const PLUGIN_ARCHIVE_ROOT_MARKERS = [
  'package.json',
  OPENCLAW_PLUGIN_MANIFEST,
  '.codex-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  'plugin.json',
];
const GATEWAY_PACKAGE_MUTATION_TIMEOUT_MS = 600_000;
const PLUGIN_STATE_READ_TIMEOUT_MS = 2000;
const REMOVAL_CONFIRMATION_READ_TIMEOUT_MS = 5_000;
const REMOVAL_BACKGROUND_CONFIRMATION_TIMEOUT_MS = 60_000;
type RemovalUnconfirmedHandler = (
  confirm: () => Promise<boolean>,
  isCurrent: () => boolean,
  reconcileMcp?: () => Promise<boolean>,
) => void;
const appendRecoveryFailure = (primary: string, recovery?: string): string =>
  recovery && recovery !== primary
    ? `${primary}\n${t('extensionPackageRecoveryFailed')}\n${recovery}`
    : primary;
const OPENCLAW_UNINSTALL_SUCCESS_PATTERN = /(?:^|\r?\n)Uninstalled plugin\s+['"][^'"\r\n]+['"]/i;
const OPENCLAW_TOGGLE_SUCCESS_PATTERN =
  /(?:^|\r?\n)(?:Enabled|Disabled) plugin\s+['"][^'"\r\n]+['"]/i;
const isPathWithinDirectory = (rootDirectory: string, candidatePath: string): boolean => {
  const relativePath = path.relative(path.resolve(rootDirectory), path.resolve(candidatePath));
  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== '..' &&
      !path.isAbsolute(relativePath))
  );
};

const reportsInstallPathFailure = (message: string, installPath: string): boolean =>
  message.split(/\r?\n/u).some(line => {
    if (!/\b(?:EACCES|EPERM|EBUSY|rename|rmdir|unlink)\b/iu.test(line)) return false;
    for (const [, single, double] of line.matchAll(/'([^'\r\n]+)'|"([^"\r\n]+)"/gu)) {
      const candidate = single ?? double;
      if (path.isAbsolute(candidate) && isPathWithinDirectory(installPath, candidate)) return true;
    }
    return false;
  });

// The CLI can print "Installed plugin" before runtime application finishes.
// Only its final lifecycle receipt is safe to treat as command completion.
const createInstallSuccessPattern = (
  extensionId: string | undefined,
  appliedOnly = false,
): RegExp | undefined => {
  if (!extensionId) return undefined;
  const escapedId = extensionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const receipt = appliedOnly
    ? 'Applied in Gateway generation \\d+\\.'
    : '(?:Applied in Gateway generation \\d+\\.|Saved for the next Gateway start\\.)';
  return new RegExp(
    `(?:^|\\r?\\n)Installed plugin:[ \\t]*${escapedId}[ \\t]*\\r?\\n${receipt}(?:\\r?\\n|$)`,
  );
};

export type { ExtensionImportResult, ExtensionImportStage, ExtensionInstallProgress };

/** Additional Main-only installation identity and source location evidence. */
type CommittedExtensionImportResult = ExtensionImportResult & {
  installPath?: string;
  fileLockTarget?: ExtensionFileLockTarget;
  nativeMcpDataSyncAttempted?: true;
  operationFailedStage?: PluginOperationStage;
};

type ReleaseExtensionFileLocks = (target: ExtensionFileLockTarget) => Promise<boolean>;

async function releaseCurrentExtensionLocks(
  target: ExtensionFileLockTarget,
  release: ReleaseExtensionFileLocks,
  ownsOperation: () => boolean,
): Promise<boolean> {
  try {
    return ownsOperation() && isExtensionFileLockTargetCurrent(target) &&
      await release(target) && ownsOperation() && isExtensionFileLockTargetCurrent(target);
  } catch {
    // Unlocking is optional. Keep the native or preflight failure when it cannot be confirmed.
    return false;
  }
}

type ExtensionRemovalResult = ExtensionDeleteResult & {
  fileLockTarget?: ExtensionFileLockTarget;
  nativeMcpDataSyncAttempted?: true;
};

type ExtensionImportOptions = {
  enableOnFirstInstall?: boolean;
  preserveActivation?: boolean;
  onOperationProgress?: OperationProgress;
  applyPackageMutation?: ApplyExtensionPackageMutation;
  onInstalled?: (result: CommittedExtensionImportResult) => Promise<CommittedExtensionImportResult>;
};

export type { InstalledOpenClawExtension };

type OperationProgress = (stage: PluginOperationStage) => void;
type ConnectedGateway = {
  request: NonNullable<OpenClawExtensionImportServiceDeps['requestGateway']>;
  isCurrent: () => boolean;
};
type ExtensionCatalogProjection = () => InstalledOpenClawExtension[];
type ExtensionConfigMutationContext = Pick<
  OpenClawConfigMutationContext, 'suspendNativeMcpData' | 'restoreNativeMcpData'
>;

type OpenClawExtensionImportServiceDeps = {
  getOpenClawEngineManager: () => OpenClawEngineManager;
  getManagedPluginIds?: () => string[];
  getNativeSkillIds?: (extensionId: string) => string[];
  requiresHotToggle?: (extensionId: string) => boolean;
  getConnectedGatewayClient?: () => Pick<GatewayClientLike, 'request'> | null;
  requestGateway?: <T>(
    method: string,
    params?: unknown,
    options?: GatewayRequestOptions,
  ) => Promise<T>;
  runConfigMutationExclusive?: <T>(operation: (config?: ExtensionConfigMutationContext) => Promise<T>) => Promise<T>;
  restartGatewayAfterMutation?: (reason: string, options?: { networkPolicyChanged?: true }) => Promise<{
    phase: string;
    message?: string;
  }>;
  directoryOperations?: ManagedDirectoryOperationCoordinator;
  runCommand?: (
    executable: string,
    args: string[],
    options: CommandOptions,
  ) => Promise<CommandResult>;
  outboundHeaderPolicy?: {
    inspectExtension: (extensionRoot: string) => ExtensionNetworkPolicyInspection | null;
    reconcile: () => EffectiveOutboundHeaderPolicySnapshot;
  };
  readPackageOwnership?: typeof readExtensionPackageOwnership;
  pluginData?: {
    inspect: typeof inspectPluginData;
    prepareRemoval: typeof preparePluginDataRemoval;
    remove: typeof removePluginData;
  };
};

const NETWORK_POLICY_LOCATION = {
  SOURCE: 'networkPolicySource',
  PREPARED: 'networkPolicyPreparedSource',
  INSTALLED: 'networkPolicyInstalled',
} as const;
const isSupportedArchive = (filePath: string): boolean => {
  const lowerPath = filePath.toLowerCase();
  return SUPPORTED_ARCHIVE_EXTENSIONS.some(extension => lowerPath.endsWith(extension));
};

const resolveExtractedPluginDirectory = (extractDir: string): string => {
  // Match the native archive installer's packed-root selection exactly. A root
  // manifest cannot hide the package/ directory that Native will actually use.
  const packed = path.join(extractDir, 'package');
  try {
    if (fs.statSync(packed).isDirectory()) return packed;
  } catch {
    // A missing package/ directory permits the remaining native layout rules.
  }
  if (PLUGIN_ARCHIVE_ROOT_MARKERS.some(marker => fs.existsSync(path.join(extractDir, marker))))
    return extractDir;
  const directories = fs.readdirSync(extractDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory());
  if (directories.length !== 1) throw new Error(t('extensionImportArchiveLayoutInvalid'));
  return path.join(extractDir, directories[0].name);
};

const assertNoSymbolicLinks = (directory: string): void => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error('Extension archives cannot contain symbolic links.');
    }
    if (entry.isDirectory()) {
      assertNoSymbolicLinks(entryPath);
    }
  }
};

const readExtensionId = (pluginDir: string): string | undefined => {
  try {
    const content = fs.readFileSync(path.join(pluginDir, OPENCLAW_PLUGIN_MANIFEST), 'utf8');
    try {
      const manifest = JSON5.parse(content) as { id?: unknown };
      if (typeof manifest.id === 'string' && manifest.id.trim()) return manifest.id.trim();
    } catch {
      // Use a narrow fallback only for the result label. The OpenClaw installer remains
      // the authority for full manifest validation.
      const match = content.match(/(?:^|[,\s{])['"]?id['"]?\s*:\s*['"]([^'"]+)['"]/m);
      if (match?.[1]?.trim()) return match[1].trim();
    }
  } catch {
    // The caller reports the missing/invalid manifest through the installer.
  }
  return undefined;
};

const findSupportedPluginManifestPath = (pluginDir: string): string | undefined => {
  const manifestPath = [
    OPENCLAW_PLUGIN_MANIFEST,
    path.join('.codex-plugin', 'plugin.json'),
    path.join('.cursor-plugin', 'plugin.json'),
    path.join('.claude-plugin', 'plugin.json'),
  ]
    .map(candidate => path.join(pluginDir, candidate))
    .find(candidate => fs.existsSync(candidate));
  if (manifestPath) return manifestPath;

  const agentManifestPath = path.join(pluginDir, 'plugin.json');
  if (!fs.existsSync(agentManifestPath)) return undefined;
  try {
    const agentManifest = JSON.parse(fs.readFileSync(agentManifestPath, 'utf8')) as unknown;
    return isRecord(agentManifest) && agentManifest.$schema === AGENT_PLUGIN_MANIFEST_SCHEMA
      ? agentManifestPath
      : undefined;
  } catch {
    return undefined;
  }
};

const validateNativePluginDirectory = (pluginDir: string): string | undefined => {
  const manifestPath = findSupportedPluginManifestPath(pluginDir);
  if (!manifestPath) {
    const hasManifestlessBundleMarker = [
      'skills',
      'commands',
      'agents',
      path.join('hooks', 'hooks.json'),
      '.mcp.json',
      '.lsp.json',
      'settings.json',
    ].some(candidate => fs.existsSync(path.join(pluginDir, candidate)));
    if (hasManifestlessBundleMarker) {
      return (
        path
          .basename(pluginDir)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-+|-+$/g, '') || 'bundle-plugin'
      );
    }
    throw new Error(
      'The selected directory is not an OpenClaw plugin. Select a code plugin or a supported bundle plugin directory.',
    );
  }
  if (path.basename(manifestPath) === OPENCLAW_PLUGIN_MANIFEST) return readExtensionId(pluginDir);
  const manifest = readJsonRecord(manifestPath);
  const rawId =
    typeof manifest.name === 'string' && manifest.name.trim()
      ? manifest.name
      : path.basename(pluginDir);
  return (
    rawId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'bundle-plugin'
  );
};

const hasRuntimeDependencies = (pluginDir: string): boolean => {
  const packagePath = path.join(pluginDir, 'package.json');
  if (!fs.existsSync(packagePath)) return false;
  try {
    const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as {
      dependencies?: unknown;
      optionalDependencies?: unknown;
    };
    return [packageJson.dependencies, packageJson.optionalDependencies].some(
      dependencies =>
        dependencies !== null &&
        typeof dependencies === 'object' &&
        !Array.isArray(dependencies) &&
        Object.keys(dependencies).length > 0,
    );
  } catch {
    return false;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isSymbolicLinkCreationError = (error: unknown): boolean => {
  let current = error;
  const visited = new Set<unknown>();
  while ((current instanceof Error || isRecord(current)) && !visited.has(current)) {
    visited.add(current);
    const record = current as { syscall?: unknown; message?: unknown; cause?: unknown };
    const syscall =
      typeof record.syscall === 'string'
        ? record.syscall.toLowerCase()
        : managedDirectoryFailureFromMessage(
            typeof record.message === 'string' ? record.message : '',
            '',
          ).syscall;
    if (syscall === 'symlink') return true;
    current = record.cause;
  }
  return false;
};

const isGatewayUnavailableError = (error: unknown): boolean => {
  if (isSymbolicLinkCreationError(error)) return false;
  if (!isRecord(error) && !(error instanceof Error)) return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (['CLIENT_TIMEOUT', 'CLIENT_CLOSED', 'ECONNREFUSED', 'ECONNRESET'].includes(code)) return true;
  const message = error instanceof Error ? error.message : '';
  return /not connected|gateway(?: client)? is unavailable|runtime adapter is unavailable|gateway request timed out|gateway client connect timeout|gateway client stopped|gateway closed|openclaw engine is not running|failed to start (?:the )?(?:openclaw )?(?:engine|gateway)|ECONNREFUSED|ECONNRESET/i.test(
    message,
  );
};

const isGatewayMutationNotSent = (error: unknown): boolean => {
  if (!isRecord(error) && !(error instanceof Error)) return false;
  // A native rejection is authoritative; its diagnostic text cannot establish
  // that the requested mutation never reached the Gateway.
  if ('gatewayCode' in error) return false;
  if ('requestSent' in error) return error.requestSent === false;
  const message = error instanceof Error ? error.message : '';
  // These exact errors originate before requestGateway invokes client.request.
  // Generic closed/reset/unavailable errors can also occur after dispatch.
  return /^(?:OpenClaw runtime adapter is unavailable\.|OpenClaw gateway client is unavailable\.|OpenClaw engine is not running\.|OpenClaw gateway client connect timeout after \d+ms\.?)$/i.test(
    message,
  );
};

const extensionTransportError = (error: unknown): string => {
  const code = isRecord(error) ? error.code : undefined;
  const message = error instanceof Error ? error.message : '';
  if (code === 'CLIENT_TIMEOUT' || /gateway (?:request timed out|client connect timeout)/i.test(message))
    return t('extensionGatewayResponseTimedOut');
  if (code === 'CLIENT_CLOSED' || code === 'ECONNRESET' || /gateway (?:closed|client stopped)/i.test(message))
    return t('extensionGatewayConnectionLost');
  return t('extensionGatewayConnectionUnavailable');
};

const readNativePluginBusyMessage = (error: unknown): string | undefined => {
  if (isNativePluginAdmissionBusy(error)) {
    return t('extensionOperationBusy');
  }
  return undefined;
};

const CAPABILITY_CONSENT_REQUIRED = 'PLUGIN_CAPABILITY_CONSENT_REQUIRED';

const readEnableAcknowledgment = (
  error: unknown,
  extensionId: string,
): { reviewToken: string } | undefined => {
  if (!isRecord(error) || typeof error.gatewayCode !== 'string' || !isRecord(error.details)) return;
  const { capabilityConsentCode, pluginId, reviewToken } = error.details;
  if (
    capabilityConsentCode !== CAPABILITY_CONSENT_REQUIRED ||
    pluginId !== extensionId ||
    typeof reviewToken !== 'string' ||
    !reviewToken.trim() ||
    hasNativePluginMutationOutcome(error)
  ) return;
  return { reviewToken };
};

const isDirectoryLockError = (error: unknown): boolean => {
  // A native preparation failure must take precedence over a generic outer code.
  if (isSymbolicLinkCreationError(error)) return false;
  let current = error;
  const visited = new Set<unknown>();
  while ((current instanceof Error || isRecord(current)) && !visited.has(current)) {
    visited.add(current);
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
    const message = typeof record.message === 'string' ? record.message : '';
    if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') return true;
    if (
      /failed to remove plugin directory .+; the plugin remains disabled and tracked so uninstall can be retried|\b(?:EACCES|EPERM|EBUSY)\b|resource busy|busy or locked|being used by another process|process cannot access|permission denied|access (?:is )?denied|operation not permitted/i.test(
        message,
      )
    ) {
      return true;
    }
    current = record.cause;
  }
  return false;
};

const readJsonRecord = (filePath: string): Record<string, unknown> => {
  try {
    const value = JSON5.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
};

const hasMultipleRuntimeEntries = (directory: string): boolean => {
  const manifest = readJsonRecord(path.join(directory, 'package.json'));
  return (
    isRecord(manifest.openclaw) &&
    Array.isArray(manifest.openclaw.extensions) &&
    manifest.openclaw.extensions.length > 1
  );
};

const sameInstallPath = (left: string, right: string): boolean => {
  const normalize = (value: string) =>
    process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  return normalize(left) === normalize(right);
};

// These native-only packages were shipped before native MCP storage became removable.
const legacyNativeMcpServices = new Map([
  ['knowledge-wiki-app', 'knowledge-wiki'],
  ['perspective-app', 'perspective'],
  ['univer-app', 'univer'],
]);

const legacyNativeMcpDataOwner = ({ installed, nativePluginIds }: {
  installed?: InstalledOpenClawExtension;
  nativePluginIds: readonly string[];
}): string | undefined => {
  if (!installed || nativePluginIds.length !== 1) return;
  const { id, installPath } = installed;
  const serviceName = legacyNativeMcpServices.get(id);
  if (!serviceName || !installPath) return;
  try {
    if (fs.realpathSync(installPath) !== installPath ||
        fs.lstatSync(path.join(installPath, APP_PLUGIN_MANIFEST), { throwIfNoEntry: false }) ||
        fs.lstatSync(path.join(installPath, 'app'), { throwIfNoEntry: false })) return;
    const packagePath = path.join(installPath, 'package.json');
    const manifestPath = path.join(installPath, OPENCLAW_PLUGIN_MANIFEST);
    if (!fs.lstatSync(packagePath).isFile() || !fs.lstatSync(manifestPath).isFile()) return;
    const metadata = readJsonRecord(packagePath);
    const entries = isRecord(metadata.openclaw) ? metadata.openclaw.extensions : undefined;
    if (metadata.name !== `@local-mcp/${id}` || metadata.app || !Array.isArray(entries) ||
        entries.length !== 1 || entries[0] !== './dist/extension.cjs') return;
    const manifest = readJsonRecord(manifestPath);
    const server = isRecord(manifest.mcpServers) ? manifest.mcpServers[serviceName] : undefined;
    if (manifest.id === id && isRecord(server) && server.command === 'node' &&
        (server.transport === undefined || server.transport === 'stdio') &&
        Array.isArray(server.args) && server.args.length === 1 && server.args[0] === './dist/server.cjs' &&
        isRecord(server.env) && server.env.PLUGIN_DATA === '${PLUGIN_DATA}') return id;
  } catch {
    // Missing or ambiguous metadata cannot establish eligibility for legacy cleanup.
  }
};

const normalizeMetadataText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const resolveExtensionDescription = (
  manifest: Record<string, unknown>,
  packageJson?: Record<string, unknown>,
): string => {
  const interfaceMetadata = isRecord(manifest.interface) ? manifest.interface : undefined;
  return (
    normalizeMetadataText(manifest.description) ??
    normalizeMetadataText(manifest.shortDescription) ??
    normalizeMetadataText(interfaceMetadata?.shortDescription) ??
    normalizeMetadataText(packageJson?.description) ??
    ''
  );
};

const readExtensionDescriptionFromDirectory = (pluginDirectory: string): string => {
  const manifestPath = findSupportedPluginManifestPath(pluginDirectory);
  const manifest = manifestPath ? readJsonRecord(manifestPath) : {};
  const packagePath = path.join(pluginDirectory, 'package.json');
  const packageJson = fs.existsSync(packagePath) ? readJsonRecord(packagePath) : undefined;
  return resolveExtensionDescription(manifest, packageJson);
};

const findBundledExtensionDirectory = (
  manager: OpenClawEngineManager,
  extensionId: string,
): string | undefined => {
  const runtimeRoot = manager.getRuntimeRoot?.();
  if (!runtimeRoot) return undefined;
  const extensionsRoot = path.resolve(runtimeRoot, 'dist', 'extensions');
  const pluginDirectory = path.resolve(extensionsRoot, extensionId);
  if (path.dirname(pluginDirectory) !== extensionsRoot || !fs.existsSync(pluginDirectory)) {
    return undefined;
  }
  return pluginDirectory;
};

type NativeToggleReceipt = {
  ok: boolean;
  restartRequired: boolean;
  warnings?: string[];
  plugin?: { id?: unknown; origin?: unknown; kind?: unknown };
  runtime?: { pluginIds?: unknown };
};

type ExtensionToggleResult = ExtensionSetEnabledResult & {
  skipNativeMcpDataSync?: true;
  refreshCatalog?: true;
};

const MEMORY_PLUGIN_KIND = 'memory';
const isMemorySlotProvider = (kinds?: string[]): boolean =>
  kinds?.length === 1 && kinds[0] === MEMORY_PLUGIN_KIND;

const isBundledMemorySlotProvider = (extensionId: string): boolean =>
  extensionId === OpenClawExtensionId.KNOWLEDGE || extensionId === OpenClawExtensionId.MEMORY_CORE;

const memorySlotForAuthoredConfig = (config: Record<string, unknown>): string | undefined => {
  const plugins = config.plugins;
  if (!isRecord(plugins)) return undefined;
  const slots = plugins.slots;
  if ([config, plugins, slots].some(ownsConfigInclude)) return undefined;
  if (slots !== undefined && !isRecord(slots)) return undefined;
  const selected = isRecord(slots) ? slots.memory : undefined;
  if (selected === undefined) return OpenClawExtensionId.MEMORY_CORE;
  if (typeof selected === 'string') return selected.trim() || OpenClawExtensionId.MEMORY_CORE;
  return undefined;
};

const receiptSelectsMemorySlot = (receipt: NativeToggleReceipt | undefined, extensionId: string): boolean => {
  if (!receipt?.plugin) return isBundledMemorySlotProvider(extensionId);
  const { kind, id } = receipt.plugin;
  return id === extensionId &&
    (kind === MEMORY_PLUGIN_KIND || (Array.isArray(kind) && kind.includes(MEMORY_PLUGIN_KIND)));
};

/** Use the existing native receipt to exclude a bundled toggle from data reconciliation. */
const isBundledToggleWithoutMcpData = (
  manager: OpenClawEngineManager,
  extensionId: string,
  receipt: NativeToggleReceipt,
): boolean => {
  const affected = receipt.runtime?.pluginIds;
  if (receipt.ok !== true || receipt.restartRequired !== false || receipt.plugin?.id !== extensionId ||
      receipt.plugin.origin !== 'bundled' || receipt.plugin.kind !== undefined ||
      !Array.isArray(affected) || affected.length !== 1 || affected[0] !== extensionId) return false;
  try {
    const directory = findBundledExtensionDirectory(manager, extensionId);
    if (!directory) return false;
    const manifest = readJsonRecord(path.join(directory, OPENCLAW_PLUGIN_MANIFEST));
    const pkg = readJsonRecord(path.join(directory, 'package.json'));
    const entries = isRecord(pkg.openclaw) ? pkg.openclaw.extensions : undefined;
    return manifest.id === extensionId && !Object.hasOwn(manifest, 'kind') &&
      !Object.hasOwn(manifest, 'mcpServers') &&
      Array.isArray(entries) && entries.length === 1 && typeof entries[0] === 'string' && !!entries[0].trim() &&
      !hasNativeMcpDataProjection(manager.getConfigPath(), manager.getStateDir(), extensionId);
  } catch {
    return false;
  }
};

const findInstalledExtensionPath = (
  extensionsRoot: string,
  extensionId: string,
): string | undefined => {
  if (!fs.existsSync(extensionsRoot)) return undefined;
  for (const entry of fs.readdirSync(extensionsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const installPath = path.join(extensionsRoot, entry.name);
    try {
      const installedId = validateNativePluginDirectory(installPath);
      if (installedId === extensionId && isPathWithinDirectory(extensionsRoot, installPath)) {
        return installPath;
      }
    } catch {
      // Ignore unrelated directories in the OpenClaw extensions root.
    }
  }
  return undefined;
};

const hasConfiguredValue = (value: unknown): boolean => {
  if (typeof value === 'string') return value.trim().length > 0;
  return isRecord(value) && Object.keys(value).length > 0;
};

const readDotEnvKeys = (filePath: string): Set<string> => {
  const keys = new Set<string>();
  try {
    for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      const value = match?.[2]?.trim();
      if (match && value && value !== "''" && value !== '""') keys.add(match[1]);
    }
  } catch {
    // Missing .env files are expected.
  }
  return keys;
};

const readExtensionConfiguration = (manager: OpenClawEngineManager) => {
  const config = readJsonRecord(manager.getConfigPath());
  let dotenvKeys: Set<string> | undefined;
  return {
    config,
    getDotEnvKeys: () => dotenvKeys ??= new Set([
      ...readDotEnvKeys(path.join(manager.getBaseDir(), '.env')),
      ...readDotEnvKeys(path.join(manager.getStateDir(), '.env')),
    ]),
  };
};

type ExtensionConfiguration = ReturnType<typeof readExtensionConfiguration>;

type LocalExtensionMetadata = Pick<InstalledOpenClawExtension, 'id' | 'name' | 'description' | 'version'> & {
  installPath: string;
  manifest: Record<string, unknown>;
};

const collectProviderEnvGroups = (manifest: Record<string, unknown>): string[][] => {
  const groups: string[][] = [];
  const addEnvVars = (envVars: unknown): void => {
    if (!Array.isArray(envVars)) return;
    const names = [
      ...new Set(
        envVars.filter(
          (envVar): envVar is string =>
            typeof envVar === 'string' &&
            /^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar) &&
            isSafeConfigPath(envVar),
        ),
      ),
    ];
    if (names.length && !groups.some(group => JSON.stringify(group) === JSON.stringify(names)))
      groups.push(names);
  };
  const setup = isRecord(manifest.setup) ? manifest.setup : {};
  const providers = Array.isArray(setup.providers) ? setup.providers : [];
  providers.forEach(provider => {
    if (isRecord(provider)) addEnvVars(provider.envVars);
  });
  return groups;
};

type ExtensionConfigurationState = {
  fields: OpenClawExtensionConfigurationField[];
  missingRequirements: string[];
};

const getExtensionConfigurationState = (
  { config, getDotEnvKeys }: ExtensionConfiguration,
  extensionId: string,
  manifest: Record<string, unknown>,
): ExtensionConfigurationState => {
  const envGroups = collectProviderEnvGroups(manifest);
  const requiredEnvVars = [...new Set(envGroups.flat())];
  const uiHints = isRecord(manifest.uiHints) ? manifest.uiHints : {};
  const sensitiveHints = Object.entries(uiHints).filter(
    (entry): entry is [string, Record<string, unknown>] =>
      isSafeConfigPath(entry[0]) && isRecord(entry[1]) && entry[1].sensitive === true,
  );
  const properties =
    isRecord(manifest.configSchema) && isRecord(manifest.configSchema.properties)
      ? manifest.configSchema.properties
      : {};
  const numericHints = Object.entries(uiHints).filter(
    ([key, hint]) =>
      isSafeConfigPath(key) &&
      isRecord(hint) &&
      hint.configurable === true &&
      isRecord(properties[key]) &&
      ['integer', 'number'].includes(String(properties[key].type)),
  );
  const pluginsConfig = isRecord(config.plugins) ? config.plugins : {};
  const pluginEntries = isRecord(pluginsConfig.entries) ? pluginsConfig.entries : {};
  const pluginEntry = isRecord(pluginEntries[extensionId]) ? pluginEntries[extensionId] : {};
  const pluginConfig = pluginEntry.config;
  const textFields = getTextConfigurationFields(manifest, pluginConfig);
  if (
    !requiredEnvVars.length &&
    !sensitiveHints.length &&
    !numericHints.length &&
    !textFields.length
  )
    return { fields: [], missingRequirements: [] };
  const configuredEnv = isRecord(config.env) ? config.env : {};
  const configuredEnvVars = isRecord(configuredEnv.vars) ? configuredEnv.vars : {};
  const dotenvKeys = getDotEnvKeys();
  const isEnvConfigured = (name: string): boolean =>
    hasConfiguredValue(process.env[name]) ||
    hasConfiguredValue(configuredEnvVars[name]) ||
    hasConfiguredValue(configuredEnv[name]) ||
    dotenvKeys.has(name);
  const hasResolvedConfiguredValue = (value: unknown): boolean => {
    if (typeof value === 'string') {
      const envReference = value.trim().match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)?.[1];
      return envReference ? isEnvConfigured(envReference) : hasConfiguredValue(value);
    }
    return hasConfiguredValue(value);
  };
  const resolveRequirement = (configPath: string): string | undefined => {
    const leafName = configPath.split('.').at(-1) || '';
    const normalizedLeaf = leafName.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
    const matches = requiredEnvVars.filter(envVar => envVar.endsWith(normalizedLeaf));
    if (matches.length === 1) return matches[0];
    return requiredEnvVars.length === 1 && sensitiveHints.length === 1
      ? requiredEnvVars[0]
      : undefined;
  };
  const fields = sensitiveHints.map<OpenClawExtensionConfigurationField>(([configPath, hint]) => {
    const requirement = resolveRequirement(configPath);
    return {
      path: configPath,
      label: typeof hint.label === 'string' && hint.label.trim() ? hint.label.trim() : configPath,
      help: typeof hint.help === 'string' && hint.help.trim() ? hint.help.trim() : undefined,
      requirement,
      sensitive: true,
      configured:
        hasResolvedConfiguredValue(getNestedValue(pluginConfig, configPath)) ||
        Boolean(requirement && isEnvConfigured(requirement)),
    };
  });
  for (const [configPath, rawHint] of numericHints) {
    const hint = rawHint as Record<string, unknown>;
    const schema = properties[configPath] as Record<string, unknown>;
    const value = getNestedValue(pluginConfig, configPath);
    fields.push({
      path: configPath,
      label: typeof hint.label === 'string' ? hint.label : configPath,
      labelKey: typeof hint.labelKey === 'string' ? hint.labelKey : undefined,
      helpKey: typeof hint.helpKey === 'string' ? hint.helpKey : undefined,
      help: typeof hint.help === 'string' ? hint.help : undefined,
      type: schema.type as 'integer' | 'number',
      sensitive: false,
      configured: typeof value === 'number',
      minimum: typeof schema.minimum === 'number' ? schema.minimum : undefined,
      maximum: typeof schema.maximum === 'number' ? schema.maximum : undefined,
      defaultValue: typeof schema.default === 'number' ? schema.default : undefined,
      value: typeof value === 'number' && Number.isFinite(value) ? value : undefined,
    });
  }
  fields.push(...textFields);
  const configContracts = isRecord(manifest.configContracts) ? manifest.configContracts : {};
  const compatibilityPaths = Array.isArray(configContracts.compatibilityRuntimePaths)
    ? configContracts.compatibilityRuntimePaths
    : [];
  const hasCompatibilityConfig = compatibilityPaths.some(
    configPath =>
      typeof configPath === 'string' &&
      hasResolvedConfiguredValue(getNestedValue(config, configPath)),
  );
  const missingRequirements: string[] = [];
  for (const candidates of envGroups) {
    const matchingFields = fields.filter(
      field => field.requirement && candidates.includes(field.requirement),
    );
    const configured =
      hasCompatibilityConfig ||
      candidates.some(isEnvConfigured) ||
      matchingFields.some(field => field.configured);
    if (!configured) missingRequirements.push(...candidates);
    if (matchingFields.length === 0) {
      fields.push({
        path: `env.vars.${candidates[0]}`,
        label: candidates[0],
        requirement: candidates[0],
        environmentVariables: candidates,
        configuredEnvironmentVariables: candidates.filter(isEnvConfigured),
        inheritedEnvironmentVariables: candidates.filter(name =>
          hasConfiguredValue(process.env[name]),
        ),
        sensitive: true,
        configured,
      });
    } else if (configured) {
      matchingFields.forEach(field => {
        field.configured = true;
      });
    }
  }
  return { fields, missingRequirements: [...new Set(missingRequirements)] };
};

const isExtensionEnabled = (config: Record<string, unknown>, extensionId: string): boolean => {
  const pluginsConfig = isRecord(config.plugins) ? config.plugins : {};
  const pluginEntries = isRecord(pluginsConfig.entries) ? pluginsConfig.entries : {};
  // OpenClaw folds policy keys while retaining the manifest ID for runtime identity.
  const policyId = normalizeOpenClawPluginPolicyId(extensionId);
  let entryEnabled: boolean | undefined;
  for (const [id, entry] of Object.entries(pluginEntries)) {
    if (normalizeOpenClawPluginPolicyId(id) !== policyId) continue;
    if (!isRecord(entry)) entryEnabled = undefined;
    else if (typeof entry.enabled === 'boolean') entryEnabled = entry.enabled;
  }

  const readPolicyIds = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
      .map(normalizeOpenClawPluginPolicyId)
      .filter(Boolean)
    : [];
  const allow = readPolicyIds(pluginsConfig.allow);
  const deny = readPolicyIds(pluginsConfig.deny);
  return (
    pluginsConfig.enabled !== false &&
    entryEnabled !== false &&
    !deny.includes(policyId) &&
    (allow.length === 0 || allow.includes(policyId))
  );
};

const updateExtensionAllowlist = (
  configPath: string,
  extensionId: string,
  operation: 'add' | 'remove',
  managedPluginIds: string[] = [],
  disableBeforeEnable = false,
): void => {
  let config: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const parsed = JSON5.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
    if (!isRecord(parsed)) throw new Error('OpenClaw configuration is not an object.');
    config = parsed;
  }

  const plugins = isRecord(config.plugins) ? config.plugins : {};
  const existingAllow = Array.isArray(plugins.allow)
    ? plugins.allow.filter((id): id is string => typeof id === 'string')
    : [];
  const policyId = normalizeOpenClawPluginPolicyId(extensionId);
  const matchesPolicyId = (id: string) => normalizeOpenClawPluginPolicyId(id) === policyId;
  const managedIds = operation === 'add' && existingAllow.length === 0 ? managedPluginIds : [];
  const allow =
    operation === 'add'
      ? [...new Set([...existingAllow, ...managedIds])]
      : existingAllow.filter(id => !matchesPolicyId(id));
  if (operation === 'add' && !allow.some(matchesPolicyId)) allow.push(extensionId);
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  // OpenClaw folds equivalent entries in order. Stage the disable on the last key.
  const entryId = disableBeforeEnable
    ? Object.keys(entries).findLast(matchesPolicyId) ?? extensionId
    : extensionId;
  const extensionEntry = isRecord(entries[entryId]) ? entries[entryId] : {};
  const shouldDisableEntry = disableBeforeEnable && extensionEntry.enabled !== false;
  if (
    !shouldDisableEntry &&
    allow.length === existingAllow.length &&
    allow.every((id, index) => id === existingAllow[index])
  ) {
    return;
  }

  plugins.allow = allow;
  if (shouldDisableEntry) {
    entries[entryId] = { ...extensionEntry, enabled: false };
    plugins.entries = entries;
  }
  config.plugins = plugins;

  const temporaryPath = `${configPath}.tmp-extension-allowlist-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    fs.renameSync(temporaryPath, configPath);
  } finally {
    try {
      if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
    } catch {
      // Best-effort cleanup for an interrupted atomic write.
    }
  }
};

const sanitizeCommandOutput = (output: string): string =>
  redactLogText(output.replace(/\u001b\[[0-9;]*m/g, ''))
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1***:***@')
    .replace(/(_authToken\s*[=:]\s*)[^\s]+/gi, '$1***')
    .trim();

const formatCommandError = (result: CommandResult): string => {
  if (result.timedOut) {
    return t('extensionCommandTimedOutUnconfirmed');
  }
  const output = sanitizeCommandOutput(result.stderr || result.stdout);
  const packagingError = output.match(
    /package install requires compiled runtime output[\s\S]*?(?=\s*Also not a valid hook pack:|$)/i,
  )?.[0];
  if (packagingError) return packagingError.trim().slice(-1200);
  return output
    ? output.slice(-1200)
    : `OpenClaw extension command exited with code ${result.exitCode}`;
};

const inferInstallerFailureStage = (result: CommandResult): ExtensionImportStage | undefined => {
  const output = `${result.stderr}\n${result.stdout}`;
  if (
    /compiled runtime output|TypeScript entry|plugin packaging issue|invalid plugin manifest|openclaw\.plugin\.json/i.test(
      output,
    )
  ) {
    return 'validating';
  }
  if (/npm (?:error|ERR!)|E404|ETARGET|ERESOLVE|node_modules/i.test(output)) {
    return 'installing_dependencies';
  }
  return undefined;
};

export class OpenClawExtensionImportService {
  private readonly runCommand: NonNullable<OpenClawExtensionImportServiceDeps['runCommand']>;
  private readonly directoryOperations: ManagedDirectoryOperationCoordinator;
  private mutationTail: Promise<void> = Promise.resolve();
  private mutationEpoch = 0;
  private catalogRead: Promise<ExtensionCatalogProjection> | undefined;
  // A failed config write or restart must not make a credential retry a no-op.
  // This state is process-local: a fresh Gateway startup reads the saved secret file.
  private readonly pendingCredentialRefresh = new Set<string>();
  private readonly pendingNumericRefresh = new Set<string>();

  constructor(private readonly deps: OpenClawExtensionImportServiceDeps) {
    this.runCommand = deps.runCommand ?? runCommand;
    this.directoryOperations =
      deps.directoryOperations ?? new ManagedDirectoryOperationCoordinator();
  }

  private requestPluginMutation<T>(
    method: NativePluginMutationMethod,
    params: unknown,
    options?: GatewayRequestOptions,
    progress?: NativePluginAdmissionProgress,
    requestGateway = this.deps.requestGateway,
  ): Promise<T> {
    if (!requestGateway) throw new Error('The native plugin Gateway is unavailable.');
    const manager = this.deps.getOpenClawEngineManager();
    const pid = manager.getGatewayProcessId?.();
    const generation = manager.getGatewayProcessGeneration?.();
    const ownerKnown =
      manager.getStatus?.().phase === 'running' &&
      typeof pid === 'number' &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof generation === 'number' &&
      Number.isSafeInteger(generation);
    return requestNativePluginMutation(
      requestOptions =>
        requestOptions
          ? requestGateway<T>(method, params, requestOptions)
          : requestGateway<T>(method, params),
      options,
      () =>
        ownerKnown &&
        manager.getStatus().phase === 'running' &&
        manager.getGatewayProcessId?.() === pid &&
        manager.getGatewayProcessGeneration?.() === generation,
      progress,
    );
  }

  private runConfigMutationExclusive<T>(operation: (config?: ExtensionConfigMutationContext) => Promise<T>): Promise<T> {
    return this.deps.runConfigMutationExclusive
      ? this.deps.runConfigMutationExclusive(operation)
      : operation();
  }

  private runMutationExclusive<T>(
    operation: () => Promise<T>,
    configMutation = true,
  ): Promise<T> {
    const run = async (): Promise<T> => {
      this.mutationEpoch += 1;
      // Concurrent readers may share discovery only within the same mutation
      // epoch. A pre-mutation request must never supply a post-mutation refresh.
      this.catalogRead = undefined;
      try {
        return await (configMutation ? this.runConfigMutationExclusive(operation) : operation());
      } finally {
        this.catalogRead = undefined;
      }
    };
    const result = this.mutationTail.then(run, run);
    this.mutationTail = result.then(
      (): void => undefined,
      (): void => undefined,
    );
    return result;
  }

  private restartGatewayAfterMutation(reason: string, options?: { networkPolicyChanged?: true }): Promise<{
    phase: string;
    message?: string;
    deferred?: boolean;
  }> {
    const manager = this.deps.getOpenClawEngineManager();
    if (manager.isGatewayMutationInProgress?.())
      return Promise.resolve({ phase: manager.getStatus().phase, deferred: true });
    if (!this.deps.restartGatewayAfterMutation) {
      throw new Error('The safe Gateway restart coordinator is unavailable.');
    }
    return options
      ? this.deps.restartGatewayAfterMutation(reason, options)
      : this.deps.restartGatewayAfterMutation(reason);
  }

  /** Apply saved state through the current Gateway before considering a restart. */
  private async reloadPluginAfterMutation(
    method: 'plugins.reload' | 'plugins.refresh',
    extensionId?: string,
    connected = this.captureConnectedGateway(),
  ): Promise<boolean> {
    if (this.deps.getConnectedGatewayClient && !connected?.isCurrent()) {
      throw new Error(t('extensionRuntimeApplicationUnconfirmed'));
    }
    const request = connected?.request ?? this.deps.requestGateway;
    if (!request || this.deps.getOpenClawEngineManager().getStatus().phase !== 'running') {
      return false;
    }
    try {
      const result = await this.requestPluginMutation<{ ok?: boolean; restartRequired?: boolean }>(
        method,
        method === 'plugins.reload' ? { plugins: [{ pluginId: extensionId }] } : {},
        { timeoutMs: NATIVE_PLUGIN_RUNTIME_MUTATION_TIMEOUT_MS },
        undefined,
        request,
      );
      if (connected?.isCurrent() === false || result?.ok !== true ||
          typeof result.restartRequired !== 'boolean') {
        throw new Error(t('extensionRuntimeApplicationUnconfirmed'));
      }
      return !result.restartRequired;
    } catch (error) {
      if (isRecord(error) && error.gatewayCode === 'INVALID_REQUEST' &&
          error.message === `unknown method: ${method}` && connected?.isCurrent() !== false) return false;
      throw error;
    }
  }

  private async syncExtensionSkills(
    extensionId: string,
    enabled: boolean,
    viaGateway: boolean,
    requestGateway = this.deps.requestGateway,
  ): Promise<void> {
    for (const skillId of this.deps.getNativeSkillIds?.(extensionId) ?? []) {
      try {
        if (viaGateway && requestGateway) {
          const result = await requestGateway<{ ok: boolean }>('skills.update', {
            skillKey: skillId,
            enabled,
          });
          if (!result.ok) throw new Error('Skill update rejected');
          continue;
        }
        const manager = this.deps.getOpenClawEngineManager();
        const cli = await manager.buildCliEnvironment();
        const result = await this.runCommand(
          requireOpenClawCliExecutable(cli.env),
          [
            cli.openclawEntry,
            'config',
            'set',
            `skills.entries.${skillId}.enabled`,
            String(enabled),
            '--strict-json',
          ],
          {
            cwd: cli.runtimeRoot,
            env: { ...cli.env, OPENCLAW_HOME: manager.getBaseDir(), ELECTRON_RUN_AS_NODE: '1' },
          },
        );
        if (result.exitCode !== 0) throw new Error('Skill update rejected');
        const config = readJsonRecord(manager.getConfigPath());
        const skills = isRecord(config.skills) ? config.skills : {};
        const entries = isRecord(skills.entries) ? skills.entries : {};
        const entry = entries[skillId];
        if (!isRecord(entry) || entry.enabled !== enabled)
          throw new Error('Skill update not persisted');
      } catch {
        // The plugin write may already have committed. Report the skill failure
        // without replaying the plugin mutation.
        throw new Error(t('appPluginSkillSyncFailed'));
      }
    }
  }

  private captureConnectedGateway(): ConnectedGateway | undefined {
    if (!this.deps.getConnectedGatewayClient) return undefined;
    const client = this.deps.getConnectedGatewayClient();
    const manager = this.deps.getOpenClawEngineManager();
    const pid = manager.getGatewayProcessId();
    if (!client || !pid || manager.getStatus().phase !== 'running') return undefined;
    const generation = manager.getGatewayProcessGeneration();
    const lifecycle = manager.getGatewayLifecycleGeneration?.();
    const isCurrent = () =>
      manager === this.deps.getOpenClawEngineManager() &&
      client === this.deps.getConnectedGatewayClient?.() &&
      pid === manager.getGatewayProcessId() && generation === manager.getGatewayProcessGeneration() &&
      lifecycle === manager.getGatewayLifecycleGeneration?.() &&
      manager.getStatus().phase === 'running';
    const unavailable = () => Object.assign(new Error('OpenClaw gateway client is unavailable.'), {
      code: 'CLIENT_CLOSED', requestSent: false,
    });
    const request = <T>(method: string, params?: unknown, options?: GatewayRequestOptions): Promise<T> => {
      if (!isCurrent()) return Promise.reject(unavailable());
      options?.assertBeforeSend?.();
      if (!isCurrent()) return Promise.reject(unavailable());
      return options
        ? client.request<T>(method, params, { timeoutMs: options.timeoutMs })
        : client.request<T>(method, params);
    };
    return { request, isCurrent };
  }

  private async readAppliedToggle(
    gateway: ConnectedGateway,
    pluginId: string,
    enabled: boolean,
    requiresMcpHandoff: boolean,
  ): Promise<boolean> {
    try {
      const catalog = await gateway.request<{
        plugins: Array<{ id: string; installed: boolean; enabled: boolean; runtime?: { state: string } }>;
      }>('plugins.list', {}, { timeoutMs: PLUGIN_STATE_READ_TIMEOUT_MS });
      if (!gateway.isCurrent() || !Array.isArray(catalog?.plugins)) return false;
      const plugin = catalog.plugins.find(entry => entry.id === pluginId);
      if (plugin?.installed !== true || plugin.enabled !== enabled) return false;
      const runtime = plugin.runtime?.state;
      if (enabled) return runtime === 'active';
      if (runtime !== 'disabled' && runtime !== 'unloaded') return false;
      if (!requiresMcpHandoff) return true;
      // Absence from the active registry does not rule out a retiring instance
      // still owning resources needed by the managed MCP handoff.
      const inspected = await gateway.request<{ plugin?: { id: string }; runtimeRetention?: unknown }>(
        'plugins.inspect', { pluginId }, { timeoutMs: PLUGIN_STATE_READ_TIMEOUT_MS },
      );
      return gateway.isCurrent() && inspected?.plugin?.id === pluginId && inspected.runtimeRetention === null;
    } catch {
      return false;
    }
  }

  private async waitForHotSkillApplication(
    skillIds: string[],
    enabled: boolean,
    requestGateway: NonNullable<OpenClawExtensionImportServiceDeps['requestGateway']>,
  ): Promise<void> {
    for (const delay of [0, 100, 250, 500, 1000, 2000, 5000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const snapshot = await requestGateway<{
        valid?: boolean;
        configRevisionHash?: string;
        appliedConfigHash?: string;
        config?: { skills?: { entries?: Record<string, { enabled?: boolean }> } };
      }>('config.get', {});
      if (
        snapshot.valid === true &&
        typeof snapshot.configRevisionHash === 'string' && snapshot.configRevisionHash.length > 0 &&
        snapshot.configRevisionHash === snapshot.appliedConfigHash &&
        skillIds.every(id => snapshot.config?.skills?.entries?.[id]?.enabled === enabled)
      )
        return;
    }
    throw new Error('Native skill configuration has not been applied.');
  }

  private async runDirectoryCommand(
    targetPath: string,
    command: () => Promise<CommandResult>,
    options: {
      preflightLockCheck?: boolean;
      canOfferFileLock?: () => boolean;
      recoverUninstall?: { release: ReleaseExtensionFileLocks; ownsOperation: () => boolean };
    } = {},
  ): Promise<{
    result: CommandResult;
    error?: string;
    fileLockTarget?: ExtensionFileLockTarget;
  }> {
    let lastResult: CommandResult | null = null;
    let commandInvoked = false;
    let nativeCommandError: string | undefined;
    let fileLockTarget: ExtensionFileLockTarget | undefined;
    const rejectDirectoryCommand = (message: string) => {
      const failure = managedDirectoryFailureFromMessage(message, targetPath);
      if (failure.reason === 'locked' && !lastResult?.timedOut &&
          (options.preflightLockCheck !== false || reportsInstallPathFailure(message, targetPath))) {
        // Pin the rejected directory before the diagnostic or other lifecycle work awaits.
        fileLockTarget = captureExtensionFileLockTarget(targetPath);
      }
      return managedDirectoryFailure(failure);
    };
    const execute = (resumeTarget?: ExtensionFileLockTarget) => this.directoryOperations.execute({
      resourceName: t('extensionDirectoryResource'),
      targetPath,
      manageRuntimeOnLock: false,
      // Recursive uninstall retains its preflight. Native installation owns a
      // staged update; an open directory handle alone cannot prove it will fail.
      preflightLockCheck: options.preflightLockCheck ?? true,
      includeProcessIdentity: true,
      operation: async () => {
        if (resumeTarget && (!options.recoverUninstall?.ownsOperation() ||
            !isExtensionFileLockTargetCurrent(resumeTarget))) {
          return managedDirectoryFailure({
            reason: 'filesystem', message: t('extensionPackageOwnershipUnconfirmed'), targetPath,
          });
        }
        commandInvoked = true;
        try {
          lastResult = await command();
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          const message = sanitizeCommandOutput(rawMessage);
          // Only an explicit native filesystem rejection can become a diagnosed
          // command failure. Transport uncertainty must keep its original evidence.
          if (options.preflightLockCheck !== false || !isRecord(error) ||
              typeof error.gatewayCode !== 'string' || !isDirectoryLockError({ message, cause: error }) ||
              !/\b(?:EACCES|EPERM|EBUSY|rename|rmdir|unlink)\b/i.test(message)) throw error;
          nativeCommandError = sanitizeInstallationFailureReason(rawMessage, [], { preserveLocalPaths: true }) ??
            t('extensionFollowupFailureReasonUnavailable');
          lastResult = { exitCode: 1, stdout: '', stderr: nativeCommandError };
          return rejectDirectoryCommand(nativeCommandError);
        }
        if (lastResult.exitCode === 0) return managedDirectorySuccess(lastResult);
        return rejectDirectoryCommand(formatCommandError(lastResult));
      },
    });
    const readLockTarget = (failure: ManagedDirectoryFailure, resumeTarget?: ExtensionFileLockTarget) => {
      const processes = failure.lockingProcesses;
      if (failure.reason !== 'locked' || !processes?.length || options.canOfferFileLock?.() === false) return;
      const target = fileLockTarget ?? (!commandInvoked
        ? resumeTarget ?? captureExtensionFileLockTarget(targetPath)
        : undefined);
      return target && { ...target, processes };
    };

    let operation = await execute();
    let lockTarget = 'failure' in operation ? readLockTarget(operation.failure) : undefined;
    const recovery = options.recoverUninstall;
    // Only the original CLI uninstall preflight can defer a command that has not been invoked.
    if (recovery && !commandInvoked && lockTarget &&
        await releaseCurrentExtensionLocks(lockTarget, recovery.release, recovery.ownsOperation)) {
      const originalTarget = lockTarget;
      operation = await execute(originalTarget);
      lockTarget = 'failure' in operation ? readLockTarget(operation.failure, originalTarget) : undefined;
    }
    if (!('failure' in operation)) {
      return { result: operation.value };
    }
    const commandError = nativeCommandError ?? (lastResult ? formatCommandError(lastResult) : undefined);
    const message = lockTarget ? commandError ?? t('extensionDirectoryInUse') : operation.failure.message;
    return {
      result: lastResult ?? { exitCode: 1, stdout: '', stderr: message },
      error: !lockTarget && commandError && !message.includes(commandError)
        ? `${commandError}\n\n${message}`
        : message,
      ...(lockTarget ? { fileLockTarget: lockTarget } : {}),
    };
  }

  private readLocalExtensions(): LocalExtensionMetadata[] {
    const manager = this.deps.getOpenClawEngineManager();
    const extensionsDir = path.join(manager.getStateDir(), 'extensions');
    if (!fs.existsSync(extensionsDir)) return [];

    return fs
      .readdirSync(extensionsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .flatMap(entry => {
        const installPath = path.join(extensionsDir, entry.name);
        try {
          const id = validateNativePluginDirectory(installPath);
          if (!id) return [];
          const manifestPath = findSupportedPluginManifestPath(installPath);
          const manifest = manifestPath ? readJsonRecord(manifestPath) : {};
          const packagePath = path.join(installPath, 'package.json');
          const packageJson = fs.existsSync(packagePath) ? readJsonRecord(packagePath) : undefined;
          return [
            {
              id,
              manifest,
              name:
                typeof manifest.name === 'string' && manifest.name.trim()
                  ? manifest.name.trim()
                  : id,
              description: resolveExtensionDescription(manifest, packageJson),
              version:
                typeof manifest.version === 'string'
                  ? manifest.version
                  : typeof packageJson?.version === 'string'
                    ? packageJson.version
                    : undefined,
              installPath,
            },
          ];
        } catch (error) {
          console.warn(
            `[OpenClawExtensionImportService] Failed to read installed extension ${entry.name}:`,
            error instanceof Error ? error.message : String(error),
          );
          return [];
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  listInstalled(): InstalledOpenClawExtension[] {
    const local = this.readLocalExtensions();
    if (!local.length) return [];
    const configuration = readExtensionConfiguration(this.deps.getOpenClawEngineManager());
    return local.map(entry => this.projectPackageEntry(entry, entry.id, configuration));
  }

  private async readPackageOwnership(
    local: ReadonlyArray<Pick<InstalledOpenClawExtension, 'id' | 'installPath'>>,
  ): Promise<ExtensionPackageOwnership[]> {
    const multiple = local.filter(entry => hasMultipleRuntimeEntries(entry.installPath));
    if (!multiple.length) return [];
    const packages = await (this.deps.readPackageOwnership ?? readExtensionPackageOwnership)(
      this.deps.getOpenClawEngineManager(),
    );
    const verified = packages.filter(owner =>
      local.some(
        entry =>
          entry.id === owner.ownerId && sameInstallPath(entry.installPath, owner.installPath),
      ),
    );
    if (multiple.some(entry => !verified.some(owner => owner.ownerId === entry.id)))
      throw new Error(t('extensionPackageOwnershipUnconfirmed'));
    return verified;
  }

  private projectPackageEntry(
    { manifest, ...local }: LocalExtensionMetadata,
    pluginId: string,
    snapshot: ExtensionConfiguration,
  ): InstalledOpenClawExtension {
    const configuration = getExtensionConfigurationState(snapshot, pluginId, manifest);
    return {
      ...local,
      id: pluginId,
      enabled: isExtensionEnabled(snapshot.config, pluginId),
      configurationFields: configuration.fields,
      missingRequirements: configuration.missingRequirements,
    };
  }

  private async resolveInstalledExtension(
    extensionId: string,
  ): Promise<InstalledOpenClawExtension | undefined> {
    const local = this.readLocalExtensions();
    const direct = local.find(entry => entry.id === extensionId);
    let installed = direct;
    if (!installed) {
      const packages = await this.readPackageOwnership(local);
      const owners = packages.filter(owner => owner.pluginIds.includes(extensionId));
      if (owners.length !== 1) return undefined;
      installed = local.find(
        entry =>
          entry.id === owners[0].ownerId && sameInstallPath(entry.installPath, owners[0].installPath),
      );
    }
    return installed ? this.projectPackageEntry(installed, extensionId,
      readExtensionConfiguration(this.deps.getOpenClawEngineManager())) : undefined;
  }

  listCatalog(): Promise<InstalledOpenClawExtension[]> {
    return this.prepareCatalog().then(project => project());
  }

  /** Discover native inventory without holding the application's settings queue. */
  prepareCatalog(): Promise<ExtensionCatalogProjection> {
    if (this.catalogRead) return this.catalogRead;
    const read = this.readCatalog();
    this.catalogRead = read;
    void read.then(
      () => {
        if (this.catalogRead === read) this.catalogRead = undefined;
      },
      () => {
        if (this.catalogRead === read) this.catalogRead = undefined;
      },
    );
    return read;
  }

  private async readCatalog(): Promise<ExtensionCatalogProjection> {
    const requestGateway = this.captureConnectedGateway()?.request;
    if (!requestGateway) throw new Error(t('extensionCatalogUnavailable'));
    const manager = this.deps.getOpenClawEngineManager();

    type PluginCatalogEntry = {
      id: string;
      name: string;
      description?: string;
      version?: string;
      kind?: string[];
      origin?: string;
      installed: boolean;
      enabled: boolean;
      state: ExtensionState | 'not-installed';
      error?: string;
      runtime?: {
        state: 'unloaded' | 'disabled' | 'active' | typeof PLUGIN_RUNTIME_SERVICE_FAILED;
        error?: string;
      };
      category?: string;
      removable?: boolean;
    };
    const result = await requestGateway<{
      plugins: PluginCatalogEntry[];
      mutationAllowed: boolean;
    }>('plugins.list', {});
    const localExtensions = this.readLocalExtensions();
    const packages = await this.readPackageOwnership(localExtensions);
    // Each caller projects current local configuration separately. IPC callers
    // can run this synchronous read after settings application or rollback;
    // mutation notifications already holding that queue project directly.
    return () => {
      const localById = new Map(localExtensions.map(extension => [extension.id, extension]));
      let configuration: ExtensionConfiguration | undefined;
      const snapshot = () => configuration ??= readExtensionConfiguration(manager);
      for (const owner of packages) {
        const local = localById.get(owner.ownerId);
        if (!local) continue;
        for (const pluginId of owner.pluginIds)
          localById.set(pluginId, local);
      }
      const managedIds = new Set(this.deps.getManagedPluginIds?.() ?? []);
      const activeMemoryProviders = result.plugins.filter(plugin =>
        plugin.installed && isMemorySlotProvider(plugin.kind) && plugin.runtime?.state === 'active',
      );
      const activeMemoryProvider = activeMemoryProviders.length === 1 ? activeMemoryProviders[0].id : undefined;

      return result.plugins
        .filter(plugin => plugin.installed)
        .map(plugin => {
          const local = localById.get(plugin.id);
          const managed = managedIds.has(plugin.id);
          const bundledDirectory =
            plugin.origin === 'bundled'
              ? findBundledExtensionDirectory(manager, plugin.id)
              : undefined;
          const manifest = local?.manifest ?? (bundledDirectory
            ? readJsonRecord(path.join(bundledDirectory, OPENCLAW_PLUGIN_MANIFEST))
            : undefined);
          const configurationState = manifest
            ? getExtensionConfigurationState(snapshot(), plugin.id, manifest)
            : undefined;
          const description =
            normalizeMetadataText(plugin.description) ??
            normalizeMetadataText(local?.description) ??
            (bundledDirectory ? readExtensionDescriptionFromDirectory(bundledDirectory) : '');
          // Memory slot exclusion differs from a desired plugin that failed or has yet to load.
          const runtimeState = plugin.runtime?.state;
          const memoryProvider = plugin.enabled && isMemorySlotProvider(plugin.kind);
          const selectedMemoryProvider = memoryProvider && runtimeState === 'unloaded' &&
            !plugin.runtime?.error && !plugin.error
              ? activeMemoryProvider ?? memorySlotForAuthoredConfig(snapshot().config)
              : undefined;
          const memoryDisabled = memoryProvider &&
            (runtimeState === 'disabled' || (!!selectedMemoryProvider && selectedMemoryProvider !== plugin.id));
          const runtimeError =
            (!memoryDisabled && plugin.runtime?.error) ||
            (runtimeState === PLUGIN_RUNTIME_SERVICE_FAILED
              ? t('extensionRuntimeServiceFailed')
              : undefined);
          return {
            id: plugin.id,
            name: plugin.name || plugin.id,
            description,
            version: plugin.version ?? local?.version,
            installPath: local?.installPath ?? bundledDirectory,
            enabled: plugin.enabled && !memoryDisabled,
            state: runtimeError
              ? ExtensionState.ERROR
              : memoryDisabled || plugin.state === 'not-installed'
                ? ExtensionState.DISABLED
                : plugin.state,
            origin: plugin.origin,
            category: plugin.category,
            kinds: plugin.kind ? [...plugin.kind] : undefined,
            error: plugin.error || runtimeError,
            removable: result.mutationAllowed && plugin.removable === true && !managed,
            canToggle: result.mutationAllowed && !managed,
            managed,
            missingRequirements: configurationState?.missingRequirements ?? [],
            configurationFields: configurationState?.fields ?? [],
          } satisfies InstalledOpenClawExtension;
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    };
  }

  async updateConfiguration(
    extensionId: string,
    values: Record<string, string>,
    onProgress?: OperationProgress,
  ): Promise<{ success: boolean; error?: string; pending?: boolean }> {
    onProgress?.(PluginOperationStage.QUEUED);
    return this.runMutationExclusive(() =>
      this.updateConfigurationExclusive(extensionId, values, onProgress),
    );
  }

  private async updateConfigurationExclusive(
    extensionId: string,
    values: Record<string, string>,
    onProgress?: OperationProgress,
  ): Promise<{ success: boolean; error?: string; pending?: boolean }> {
    onProgress?.(PluginOperationStage.VALIDATING);
    if (this.deps.getManagedPluginIds?.().includes(extensionId)) {
      return { success: false, error: 'Managed extensions cannot be reconfigured here.' };
    }
    const installed = await this.resolveInstalledExtension(extensionId);
    const manager = this.deps.getOpenClawEngineManager();
    const pluginDirectory =
      installed?.installPath ?? findBundledExtensionDirectory(manager, extensionId);
    if (!pluginDirectory) return { success: false, error: 'Extension is not installed.' };
    const manifestPath = findSupportedPluginManifestPath(pluginDirectory);
    const manifest = manifestPath ? readJsonRecord(manifestPath) : {};
    const fields = getExtensionConfigurationState(readExtensionConfiguration(manager), extensionId, manifest).fields;
    const fieldsByPath = new Map<string, OpenClawExtensionConfigurationField>();
    for (const field of fields) {
      const paths = field.environmentVariables?.map(name => `env.vars.${name}`) ?? [field.path];
      for (const fieldPath of paths) fieldsByPath.set(fieldPath, field);
    }
    const updates = Object.entries(values).filter(
      ([configPath, value]) =>
        typeof value === 'string' &&
        isSafeConfigPath(configPath) &&
        fieldsByPath.has(configPath) &&
        ((fieldsByPath.get(configPath)?.type === 'string' &&
          !fieldsByPath.get(configPath)?.sensitive) ||
          value.trim().length > 0),
    );
    if (updates.length === 0) {
      return { success: false, error: 'Enter at least one supported configuration value.' };
    }
    for (const [fieldPath, value] of updates) {
      const field = fieldsByPath.get(fieldPath)!;
      if (
        field.type === 'string' &&
        !field.sensitive &&
        !isValidTextConfigurationValue(field, value)
      ) {
        return { success: false, error: t('extensionConfigurationTextInvalid') };
      }
      if (field.type === 'integer' || field.type === 'number') {
        const number = Number(value);
        if (
          !Number.isFinite(number) ||
          (field.type === 'integer' && !Number.isSafeInteger(number)) ||
          (field.minimum !== undefined && number < field.minimum) ||
          (field.maximum !== undefined && number > field.maximum)
        )
          return { success: false, error: t('extensionConfigurationNumberInvalid') };
      }
    }
    const numericOnly = updates.every(([fieldPath]) =>
      ['integer', 'number'].includes(fieldsByPath.get(fieldPath)?.type ?? ''),
    );
    const statusMethod =
      isRecord(manifest.configContracts) &&
      typeof manifest.configContracts.configurationStatusMethod === 'string' &&
      /^[a-zA-Z][a-zA-Z0-9_.-]{0,100}$/.test(manifest.configContracts.configurationStatusMethod)
        ? manifest.configContracts.configurationStatusMethod
        : undefined;
    const confirmNumeric = async (
      acknowledged: boolean,
      request: OpenClawExtensionImportServiceDeps['requestGateway'],
    ): Promise<boolean> => {
      if (!statusMethod) return acknowledged;
      try {
        const reply = await request?.<{
          ready?: boolean;
          configuration?: unknown;
        }>(statusMethod, {});
        return (
          reply?.ready === true &&
          isRecord(reply.configuration) &&
          updates.every(
            ([fieldPath, value]) =>
              getNestedValue(reply.configuration, fieldPath) === Number(value),
          )
        );
      } catch {
        return false;
      }
    };
    if (
      updates.some(([fieldPath]) => {
        const field = fieldsByPath.get(fieldPath);
        return (
          field?.environmentVariables &&
          field.inheritedEnvironmentVariables?.includes(fieldPath.slice('env.vars.'.length))
        );
      })
    ) {
      return { success: false, error: t('extensionCredentialInherited') };
    }

    const configPath = manager.getConfigPath();
    const temporaryPath = `${configPath}.tmp-extension-${Date.now()}`;
    let temporaryCreated = false;
    let initialPhase = manager.getStatus().phase;
    const wasRuntimeActive = initialPhase === 'running' || initialPhase === 'starting';
    try {
      if (initialPhase === 'starting') {
        initialPhase = (await manager.startGateway()).phase;
      }
      const configGateway = initialPhase === 'running' ? this.captureConnectedGateway() : undefined;
      const request = this.deps.getConnectedGatewayClient ? configGateway?.request : this.deps.requestGateway;
      let config: Record<string, unknown> = {};
      if (fs.existsSync(configPath)) {
        const parsed = JSON5.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
        if (!isRecord(parsed)) throw new Error('OpenClaw configuration is not an object.');
        config = parsed;
      }
      const previousConfig = JSON.stringify(config);
      const plugins = isRecord(config.plugins) ? config.plugins : {};
      const entries = isRecord(plugins.entries) ? plugins.entries : {};
      const entry = isRecord(entries[extensionId]) ? entries[extensionId] : {};
      const pluginConfig = isRecord(entry.config) ? entry.config : {};
      const secretValues = Object.fromEntries(
        updates.filter(
          ([fieldPath]) =>
            !fieldsByPath.get(fieldPath)?.environmentVariables &&
            isExtensionSecretReferenceField(manifest, fieldPath),
        ),
      );
      onProgress?.(PluginOperationStage.SAVING_CONFIGURATION);
      const secretUpdate = saveExtensionSecrets(
        config,
        manager.getStateDir(),
        extensionId,
        secretValues,
      );
      if (secretUpdate.changed && wasRuntimeActive) {
        this.pendingCredentialRefresh.add(extensionId);
      }
      const needsCredentialRefresh = this.pendingCredentialRefresh.has(extensionId);
      updates.forEach(([fieldPath, value]) => {
        const environmentVariables = fieldsByPath.get(fieldPath)?.environmentVariables;
        if (environmentVariables?.length) {
          const env = isRecord(config.env) ? config.env : {};
          const vars = isRecord(env.vars) ? env.vars : {};
          const name = fieldPath.slice('env.vars.'.length);
          vars[name] = value;
          if (typeof env[name] === 'string') delete env[name];
          env.vars = vars;
          config.env = env;
        } else {
          const field = fieldsByPath.get(fieldPath)!;
          if (field.type === 'string' && !field.sensitive && value === '') {
            deleteNestedValue(pluginConfig, fieldPath);
          } else {
            setNestedValue(
              pluginConfig,
              fieldPath,
              field.type === 'integer' || field.type === 'number'
                ? Number(value)
                : (secretUpdate.references[fieldPath] ?? value),
            );
          }
          entry.config = pluginConfig;
          entries[extensionId] = entry;
          plugins.entries = entries;
          config.plugins = plugins;
        }
      });

      if (
        JSON.stringify(config) === previousConfig &&
        !secretUpdate.changed &&
        !needsCredentialRefresh
      ) {
        if (numericOnly && this.pendingNumericRefresh.has(extensionId)) {
          const applied = initialPhase === 'running' && (await confirmNumeric(false, request));
          if (applied) this.pendingNumericRefresh.delete(extensionId);
          return { success: true, pending: !applied };
        }
        return { success: true };
      }
      const reloadGeneration =
        initialPhase === 'running' && !secretUpdate.changed && !needsCredentialRefresh
          ? manager.getGatewayConfigReloadGeneration()
          : null;

      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(temporaryPath, '', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      temporaryCreated = true;
      restrictCredentialFile(temporaryPath);
      fs.writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      fs.renameSync(temporaryPath, configPath);
      // Retain application state until the runtime acknowledges the persisted config.
      if (wasRuntimeActive && !numericOnly) this.pendingCredentialRefresh.add(extensionId);

      if (numericOnly) {
        onProgress?.(PluginOperationStage.CONFIRMING);
        this.pendingNumericRefresh.add(extensionId);
        let acknowledged = false;
        try {
          acknowledged =
            reloadGeneration !== null &&
            (await manager.waitForGatewayConfigReload(reloadGeneration));
        } catch {
          /* Saved; never restart long-running work for an acknowledgement failure. */
        }
        const applied = initialPhase === 'running' && (await confirmNumeric(acknowledged, request));
        if (applied) this.pendingNumericRefresh.delete(extensionId);
        return { success: true, pending: !applied };
      }

      if (wasRuntimeActive || needsCredentialRefresh) {
        onProgress?.(PluginOperationStage.APPLYING_CONFIGURATION);
        if (
          reloadGeneration !== null &&
          (await manager.waitForGatewayConfigReload(reloadGeneration))
        ) {
          this.pendingCredentialRefresh.delete(extensionId);
          return { success: true };
        }
        if (
          initialPhase === 'running' &&
          (this.deps.requestGateway || this.deps.getConnectedGatewayClient) &&
          updates.every(([fieldPath]) => !fieldsByPath.get(fieldPath)?.environmentVariables)
        ) {
          if (!request || configGateway?.isCurrent() === false) {
            throw new Error(t('extensionRuntimeApplicationUnconfirmed'));
          }
          if (Object.keys(secretValues).length > 0) {
            // Rotation can leave the SecretRef and config file unchanged. Refresh
            // native prepared secrets before reloading the capturing plugin.
            const refreshed = await request<{ ok?: boolean }>('secrets.reload', {});
            if (refreshed?.ok !== true) throw new Error(t('extensionCredentialRefreshUnconfirmed'));
          }
          if (await this.reloadPluginAfterMutation('plugins.reload', extensionId, configGateway)) {
            this.pendingCredentialRefresh.delete(extensionId);
            return { success: true };
          }
        }
        onProgress?.(PluginOperationStage.RESTARTING_GATEWAY);
        const status = await this.restartGatewayAfterMutation('extension-config-change');
        if (status.phase !== 'running' && !status.deferred) {
          return {
            success: false,
            error:
              status.message ||
              'Extension configuration was saved, but the OpenClaw Gateway failed to restart.',
          };
        }
        this.pendingCredentialRefresh.clear();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update extension configuration',
      };
    } finally {
      try {
        if (temporaryCreated && fs.existsSync(temporaryPath))
          fs.rmSync(temporaryPath, { force: true });
      } catch {
        // Best-effort cleanup for an interrupted atomic write.
      }
    }
  }

  private async resolveRemovalTarget(extensionId: string) {
    const managedIds = this.deps.getManagedPluginIds?.() ?? [];
    if (managedIds.includes(extensionId)) throw new Error('Managed extensions cannot be deleted.');
    const local = this.listInstalled();
    const direct = local.find(entry => entry.id === extensionId);
    const packages = await this.readPackageOwnership(direct ? [direct] : local);
    const owners = packages.filter(owner =>
      owner.ownerId === extensionId || owner.pluginIds.includes(extensionId));
    if (owners.length > 1) throw new Error(t('extensionPackageOwnershipUnconfirmed'));
    const owner = owners[0];
    const installed = direct ?? (owner && local.find(entry =>
      entry.id === owner.ownerId && sameInstallPath(entry.installPath, owner.installPath)));
    const nativePluginIds = [...new Set([
      extensionId,
      ...(installed ? [installed.id] : []),
      ...(owner ? [owner.ownerId, ...owner.pluginIds] : []),
    ])];
    if (nativePluginIds.some(id => managedIds.includes(id)))
      throw new Error('Managed extensions cannot be deleted.');
    // Native IDs have a broader syntax than managed data owners. Keep exact
    // identities; never map a differently cased ID to another plugin's data.
    const dataPluginIds = nativePluginIds.filter(id => {
      try { assertPluginDataId(id); return true; }
      catch { return false; }
    });
    return { installed, owner, nativePluginIds, dataPluginIds };
  }

  /** Read package-owned data without starting Gateway or executing plugin code. */
  async getDataInfo(extensionId: string): Promise<ExtensionDataInfoResult> {
    try {
      const target = await this.resolveRemovalTarget(extensionId);
      const { installed, owner, dataPluginIds } = target;
      if (!installed && !owner) throw new Error(t('extensionPackageOwnershipUnconfirmed'));
      if (!dataPluginIds.length)
        return { success: true, exists: false, bytes: 0, canDelete: true };
      const info = await (this.deps.pluginData?.inspect ?? inspectPluginData)(
        this.deps.getOpenClawEngineManager().getStateDir(), dataPluginIds, legacyNativeMcpDataOwner(target),
      );
      return {
        success: true, exists: info.exists, bytes: info.bytes, canDelete: info.canDelete,
        ...(info.retained ? { retained: true as const } : {}),
        ...(info.reason ? { error: sanitizeInstallationFailureReason(info.reason) } : {}),
      };
    } catch (error) {
      return {
        success: false,
        error: sanitizeInstallationFailureReason(error instanceof Error ? error.message : error) ??
          t('extensionDataInspectionFailed'),
      };
    }
  }

  async delete(
    extensionId: string,
    onProgress?: OperationProgress,
    applyPackageMutation?: ApplyExtensionPackageMutation,
    options: {
      deleteData?: boolean;
      onRemovalUnconfirmed?: RemovalUnconfirmedHandler;
      releaseFileLocks?: ReleaseExtensionFileLocks;
    } = {},
  ): Promise<ExtensionRemovalResult> {
    onProgress?.(PluginOperationStage.QUEUED);
    return this.runMutationExclusive(async () => {
      onProgress?.(PluginOperationStage.VALIDATING);
      // Resolve package ownership after earlier extension mutations complete.
      // A child entry removes its entire package, including any App companion.
      let target: Awaited<ReturnType<OpenClawExtensionImportService['resolveRemovalTarget']>>;
      try { target = await this.resolveRemovalTarget(extensionId); }
      catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
      const { installed, owner, nativePluginIds, dataPluginIds } = target;
      const installPath = owner?.installPath ?? installed?.installPath;
      if (options.deleteData && (!applyPackageMutation || (!installed && !owner) || !dataPluginIds.length))
        return { success: false, error: t('extensionDataRemovalUnavailable') };
      let mode: ExtensionPackageLifecycleMode = ExtensionPackageLifecycleMode.HOT;
      return removeExtensionPackage(
        () => this.runConfigMutationExclusive(async config => {
          if (options.deleteData && mode !== ExtensionPackageLifecycleMode.STOPPED)
            return { success: false, error: t('extensionDataRemovalUnavailable') };
          // Freeze all package-owned paths only after Main drained and Native stopped.
          // Unsafe or changed data prevents admission before uninstall is sent.
          const removal = options.deleteData
            ? await (this.deps.pluginData?.prepareRemoval ?? preparePluginDataRemoval)(
                this.deps.getOpenClawEngineManager().getStateDir(), dataPluginIds, legacyNativeMcpDataOwner(target),
              )
            : undefined;
          let restoreMcp: ((confirmed: boolean) => Promise<boolean>) | undefined;
          let result = await this.deleteExclusive(
            extensionId, onProgress, installed, mode, !!applyPackageMutation,
            !config ? options.onRemovalUnconfirmed : options.onRemovalUnconfirmed && ((confirm, isCurrent) =>
              options.onRemovalUnconfirmed?.(confirm, isCurrent, async () =>
                this.runConfigMutationExclusive(async context =>
                  context ? context.restoreNativeMcpData(nativePluginIds, isCurrent) : false))),
            config && (async isCurrent => {
              const suspensionId = randomUUID();
              restoreMcp = confirmed => config.restoreNativeMcpData(
                nativePluginIds, isCurrent, confirmed ? undefined : suspensionId);
              if (!await config.suspendNativeMcpData(nativePluginIds, isCurrent, { installPath, suspensionId }))
                restoreMcp = undefined;
            }),
            options.releaseFileLocks,
          );
          if (restoreMcp && !result.operationUnconfirmed) {
            // Native discovery decides which owners are still enabled. A failed
            // directory removal can already have durably disabled the plugin.
            onProgress?.(PluginOperationStage.APPLYING_CONFIGURATION);
            try {
              await restoreMcp(result.success);
              result = { ...result, nativeMcpDataSyncAttempted: true };
            } catch {
              result = {
                ...result, nativeMcpDataSyncAttempted: true, refreshWarning: true,
                failedStage: result.failedStage ?? PluginOperationStage.APPLYING_CONFIGURATION,
                error: [result.error, t('extensionNativeMcpServiceRestoreFailed')].filter(Boolean).join('\n'),
              };
            }
          }
          if (!removal || !result.success || result.operationUnconfirmed) return result;
          onProgress?.(PluginOperationStage.CLEANING_PLUGIN_DATA);
          try {
            await (this.deps.pluginData?.remove ?? removePluginData)(removal);
            return result;
          } catch (error) {
            const detail = sanitizeInstallationFailureReason(
              error instanceof Error ? error.message : error, [], { preserveLocalPaths: true },
            );
            return {
              ...result,
              refreshWarning: true as const,
              failedStage: result.failedStage ?? PluginOperationStage.CLEANING_PLUGIN_DATA,
              error: [result.error, t('extensionDataRemovalFailed'), detail].filter(Boolean).join('\n'),
            };
          }
        }),
        applyPackageMutation
          ? operation => applyPackageMutation({
              nativePluginIds,
              ...(options.deleteData ? { requireStopped: true as const } : {}),
              ...(installPath ? { installPath } : {}),
            }, selectedMode => {
              mode = selectedMode;
              return operation();
            })
          : undefined,
      );
    }, false);
  }

  private async deleteExclusive(
    extensionId: string,
    reportProgress?: OperationProgress,
    installedBeforeGateway?: InstalledOpenClawExtension,
    mode: ExtensionPackageLifecycleMode = ExtensionPackageLifecycleMode.HOT,
    routed = false,
    onRemovalUnconfirmed?: RemovalUnconfirmedHandler,
    suspendManagedMcp?: (isCurrent: () => boolean) => Promise<void>,
    releaseFileLocks?: ReleaseExtensionFileLocks,
  ): Promise<ExtensionRemovalResult> {
    let currentStage: PluginOperationStage = PluginOperationStage.VALIDATING;
    const onProgress: OperationProgress = stage => {
      currentStage = stage;
      reportProgress?.(stage);
    };
    onProgress(PluginOperationStage.VALIDATING);
    if (this.deps.getManagedPluginIds?.().includes(extensionId)) {
      return { success: false, error: 'Managed extensions cannot be deleted.' };
    }
    const manager = this.deps.getOpenClawEngineManager();
    const initialPhase = manager.getStatus().phase;
    const wasRuntimeActive = initialPhase === 'running' || initialPhase === 'starting';
    const connectedGateway = mode === ExtensionPackageLifecycleMode.STOPPED
      ? undefined : this.captureConnectedGateway();
    const requestGateway = mode === ExtensionPackageLifecycleMode.STOPPED
      ? undefined
      : this.deps.getConnectedGatewayClient
        ? connectedGateway?.request
        : routed ? undefined : this.deps.requestGateway;
    if (routed && mode === ExtensionPackageLifecycleMode.HOT && !requestGateway)
      return { success: false, error: t('extensionHotToggleUnavailable') };
    if (mode === ExtensionPackageLifecycleMode.STOPPED && !manager.isGatewayMutationInProgress?.())
      return { success: false, error: 'The stopped Gateway package mutation lease is unavailable.' };
    const gatewayClient = this.deps.getConnectedGatewayClient?.();
    const gatewayProcessId = manager.getGatewayProcessId?.();
    const gatewayGeneration = manager.getGatewayProcessGeneration?.();
    const gatewayLifecycle = manager.getGatewayLifecycleGeneration?.();
    const mutationEpoch = this.mutationEpoch;
    const ownsGateway = (): boolean =>
      this.mutationEpoch === mutationEpoch && (!this.deps.getConnectedGatewayClient ||
        (manager === this.deps.getOpenClawEngineManager() &&
          gatewayClient === this.deps.getConnectedGatewayClient() &&
          gatewayProcessId === manager.getGatewayProcessId?.() &&
          gatewayGeneration === manager.getGatewayProcessGeneration?.() &&
          gatewayLifecycle === manager.getGatewayLifecycleGeneration?.()));
    const confirmRemoval = async (
      waitForCompletion = true,
      timeoutMs = PLUGIN_STATE_READ_TIMEOUT_MS,
    ): Promise<boolean> => {
      if (!installedBeforeGateway || !requestGateway) return false;
      const deadline = Date.now() + timeoutMs;
      let interval = 100;
      while (ownsGateway() && manager.getStatus().phase === 'running' && Date.now() < deadline) {
        try {
          const catalog = await requestGateway<{
            plugins: Array<{ id: string; installed: boolean }>;
          }>('plugins.list', {}, {
            timeoutMs: Math.min(REMOVAL_CONFIRMATION_READ_TIMEOUT_MS, deadline - Date.now()),
          });
          if (!ownsGateway() || !Array.isArray(catalog?.plugins)) return false;
          if (!catalog.plugins.some(plugin => plugin.id === extensionId && plugin.installed) &&
              !fs.existsSync(installedBeforeGateway.installPath)) return true;
        } catch (error) {
          // Only observation is retried. A replacement Gateway cannot confirm
          // this request, and an explicit native rejection remains authoritative.
          if (!isGatewayUnavailableError(error) || (isRecord(error) && 'gatewayCode' in error))
            return false;
        }
        if (!waitForCompletion) return false;
        const remaining = deadline - Date.now();
        if (!ownsGateway() || remaining <= 0) return false;
        await new Promise(resolve => setTimeout(resolve, Math.min(interval, remaining)));
        interval = Math.min(interval * 2, 2000);
      }
      return false;
    };
    const policyDigestBefore = this.deps.outboundHeaderPolicy?.reconcile().digest;
    type FollowupFailure = { error: string; failedStage: PluginOperationStage };
    let removalConfirmed = false;
    const completedRemoval = (
      failure?: FollowupFailure,
      warnings?: string[],
    ): ExtensionDeleteResult => ({
      success: true,
      ...(warnings ? { warnings } : {}),
      ...(failure
        ? {
            refreshWarning: true,
            failedStage: failure.failedStage,
            error: `${t(
              failure.failedStage === PluginOperationStage.APPLYING_CONFIGURATION
                ? 'extensionRemovalRuntimeApplyFailed'
                : failure.failedStage === PluginOperationStage.SAVING_CONFIGURATION
                  ? 'extensionRemovalAllowlistCleanupFailed'
                  : failure.failedStage === PluginOperationStage.CONFIRMING
                    ? 'extensionRemovalCommandCleanupFailed'
                  : 'extensionRemovalSavedRecoveryFailed',
            )}\n${failure.error}`,
          }
        : {}),
    });
    const convergePolicy = async (
      forceRestart = false,
      allowNativeRefresh = false,
    ): Promise<FollowupFailure | undefined> => {
      let failedStage: PluginOperationStage = PluginOperationStage.APPLYING_CONFIGURATION;
      try {
        if (this.deps.outboundHeaderPolicy) onProgress(failedStage);
        const policyDigestAfter = this.deps.outboundHeaderPolicy?.reconcile().digest;
        if (manager.isGatewayMutationInProgress?.()) return undefined;
        if (!forceRestart && (!wasRuntimeActive || policyDigestAfter === policyDigestBefore)) {
          return undefined;
        }
        if (!ownsGateway()) throw new Error('The OpenClaw Gateway changed during extension removal.');
        let nativeRestartRequired = forceRestart &&
          (allowNativeRefresh || policyDigestAfter === policyDigestBefore);
        if (forceRestart && allowNativeRefresh && requestGateway &&
            manager.getStatus().phase === 'running') {
          onProgress(failedStage);
          nativeRestartRequired = !await this.reloadPluginAfterMutation('plugins.refresh', undefined, connectedGateway);
        }
        if (!nativeRestartRequired &&
            (!wasRuntimeActive || policyDigestAfter === policyDigestBefore)) return undefined;
        if (!ownsGateway()) throw new Error('The OpenClaw Gateway changed during extension removal.');
        failedStage = PluginOperationStage.RESTARTING_GATEWAY;
        onProgress(failedStage);
        const status = await this.restartGatewayAfterMutation(
          nativeRestartRequired ? 'extension-delete' : 'extension-network-policy-change',
          nativeRestartRequired && policyDigestAfter !== policyDigestBefore
            ? { networkPolicyChanged: true } : undefined,
        );
        return status.phase === 'running' || status.deferred
          ? undefined
          : {
              failedStage,
              error: status.message ||
                'Extension state changed, but the OpenClaw Gateway failed to restart.',
            };
      } catch (error) {
        return {
          failedStage,
          error: error instanceof Error
            ? error.message
            : 'Extension state changed, but the OpenClaw Gateway failed to restart.',
        };
      }
    };
    const settleRemoval = async (error: string): Promise<ExtensionRemovalResult> => {
      onProgress(PluginOperationStage.CONFIRMING);
      if (await confirmRemoval()) {
        removalConfirmed = true;
        return completedRemoval(await convergePolicy(true, true));
      }
      if (installedBeforeGateway && ownsGateway() && onRemovalUnconfirmed) {
        let confirmation: Promise<boolean> | undefined;
        try {
          onRemovalUnconfirmed(
            () => confirmation ??= confirmRemoval(true, REMOVAL_BACKGROUND_CONFIRMATION_TIMEOUT_MS).then(removed => {
              if (removed && ownsGateway()) this.catalogRead = undefined;
              return removed;
            }),
            () => ownsGateway() && manager.getStatus().phase === 'running' &&
              !fs.existsSync(installedBeforeGateway.installPath),
          );
        } catch {
          // The observer cannot alter the native removal evidence.
        }
      }
      return {
        success: false,
        operationUnconfirmed: true,
        failedStage: PluginOperationStage.CONFIRMING,
        error,
      };
    };
    // The local queue captured the exact path before lifecycle selection. A failed
    // recursive removal may erase its manifest; never guess a new target afterwards.
    let gatewayMutationError: unknown;
    // Package mutations deliberately hold the Gateway stopped. Dispatching an
    // RPC here would attempt startup under that lease and fail before uninstall.
    // No request has been sent, so use the native offline CLI once; the package
    // mutation owner alone restores the Gateway after releasing the lease.
    if (requestGateway && !manager.isGatewayMutationInProgress?.()) {
      try {
        await suspendManagedMcp?.(ownsGateway);
      } catch {
        return {
          success: false,
          failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
          error: t('extensionNativeMcpRemovalPreparationFailed'),
        };
      }
      const ownsHotUninstall = () => Boolean(gatewayClient) && ownsGateway() &&
        manager.getStatus().phase === 'running' && !manager.isGatewayMutationInProgress?.();
      let resumedTarget: ExtensionFileLockTarget | undefined;
      for (;;) {
        const targetBeforeSend = resumedTarget;
        try {
          onProgress?.(PluginOperationStage.UNINSTALLING);
          const result = await this.requestPluginMutation<{
            ok: true;
            restartRequired: boolean;
            warnings?: string[];
          }>('plugins.uninstall', { pluginId: extensionId }, {
            timeoutMs: GATEWAY_PACKAGE_MUTATION_TIMEOUT_MS,
            ...(targetBeforeSend ? { assertBeforeSend: () => {
              if (!ownsHotUninstall() || !isExtensionFileLockTargetCurrent(targetBeforeSend))
                throw new Error(t('extensionPackageOwnershipUnconfirmed'));
            } } : {}),
          }, {
            onAdmissionWait: () => onProgress?.(PluginOperationStage.QUEUED),
            onAdmissionResume: () => onProgress?.(PluginOperationStage.UNINSTALLING),
          }, requestGateway);
          if (result?.ok !== true || typeof result.restartRequired !== 'boolean')
            return settleRemoval(t('extensionUninstallReceiptInvalid'));
          removalConfirmed = true;
          return completedRemoval(await convergePolicy(result.restartRequired, true), result.warnings);
        } catch (error) {
          const failedStage = currentStage;
          if (removalConfirmed) {
            return completedRemoval({
              failedStage,
              error: error instanceof Error ? error.message : t('extensionRemovalConfirmationFailed'),
            });
          }
          gatewayMutationError = error;
          if (
            isDirectoryLockError(error) &&
            (!isGatewayUnavailableError(error) || (isRecord(error) && 'gatewayCode' in error))
          ) {
            const failedDirectory = error instanceof Error && isRecord(error) && error.gatewayCode === 'UNAVAILABLE'
              ? /^Failed to remove plugin directory (.+); the plugin remains disabled and tracked so uninstall can be retried\.$/i.exec(error.message.split(/\r?\n/u, 1)[0])?.[1]
              : undefined;
            const fileLockTarget = installedBeforeGateway && failedDirectory &&
                sameInstallPath(installedBeforeGateway.installPath, failedDirectory)
              ? captureExtensionFileLockTarget(installedBeforeGateway.installPath)
              : undefined;
            onProgress(PluginOperationStage.CONFIRMING);
            if (await confirmRemoval(false)) {
              // The uninstall committed and only its response was lost. Do not
              // repeat the destructive mutation; only converge the live runtime.
              return completedRemoval(await convergePolicy(true, true));
            }
            if (!resumedTarget && fileLockTarget && releaseFileLocks &&
                await releaseCurrentExtensionLocks(fileLockTarget, releaseFileLocks, ownsHotUninstall)) {
              resumedTarget = fileLockTarget;
              continue;
            }
            return {
              success: false,
              failedStage,
              error: readNativePluginBusyMessage(error) ??
                (error instanceof Error ? error.message : 'Failed to delete plugin'),
              ...(fileLockTarget ? { fileLockTarget } : {}),
            };
          } else if (isGatewayUnavailableError(error) && isGatewayMutationNotSent(error)) {
            if (routed || resumedTarget) return {
              success: false,
              failedStage,
              error: t('extensionHotToggleUnavailable'),
            };
            // Offline recovery is safe only with evidence that this mutation was
            // not dispatched. A timeout or closed socket may leave it in progress.
            break;
          } else if (
            isGatewayUnavailableError(error) &&
            (!isRecord(error) || !('gatewayCode' in error))
          ) {
            return settleRemoval(extensionTransportError(error));
          } else {
            const convergenceError = await convergePolicy();
            return {
              success: false,
              failedStage,
              error: appendRecoveryFailure(
                readNativePluginBusyMessage(error) ??
                (error instanceof Error ? error.message : 'Failed to delete plugin'),
                convergenceError?.error,
              ),
            };
          }
        }
      }
    }
    const gatewayMayNeedRestore =
      wasRuntimeActive && !!gatewayMutationError && isGatewayUnavailableError(gatewayMutationError);
    const installed = installedBeforeGateway;
    if (!installed) {
      return {
        success: false,
        error:
          gatewayMutationError instanceof Error
            ? gatewayMutationError.message
            : 'Extension is not installed.',
      };
    }

    try {
      onProgress(PluginOperationStage.PREPARING_RUNTIME);
      const cli = await manager.buildCliEnvironment();
      let allowlistError = '';
      const command = await this.runDirectoryCommand(installed.installPath, async () => {
        onProgress?.(PluginOperationStage.UNINSTALLING);
        const result = await this.runCommand(
          requireOpenClawCliExecutable(cli.env),
          [cli.openclawEntry, 'plugins', 'uninstall', extensionId, '--force'],
          {
            cwd: cli.runtimeRoot,
            env: {
              ...cli.env,
              OPENCLAW_HOME: manager.getBaseDir(),
              ELECTRON_RUN_AS_NODE: '1',
            },
            successPattern: OPENCLAW_UNINSTALL_SUCCESS_PATTERN,
          },
        );
        if (result.exitCode === 0 && !fs.existsSync(installed.installPath)) {
          removalConfirmed = true;
          try {
            onProgress(PluginOperationStage.SAVING_CONFIGURATION);
            updateExtensionAllowlist(manager.getConfigPath(), extensionId, 'remove');
          } catch (error) {
            allowlistError = error instanceof Error ? error.message : String(error);
          }
        }
        return result;
      }, releaseFileLocks ? {
        recoverUninstall: {
          release: releaseFileLocks,
          ownsOperation: () => ownsGateway() && (mode !== ExtensionPackageLifecycleMode.STOPPED ||
            manager.isGatewayMutationInProgress?.() === true),
        },
      } : undefined);
      const result = command.result;
      if (result.exitCode !== 0) {
        const failedStage = currentStage;
        const error = command.error ?? formatCommandError(result);
        const convergenceError = await convergePolicy(gatewayMayNeedRestore);
        if (result.nativeReceiptObserved && !fs.existsSync(installed.installPath)) {
          return completedRemoval({
            failedStage: PluginOperationStage.CONFIRMING,
            error: appendRecoveryFailure(error, convergenceError?.error),
          });
        }
        console.error('[OpenClawExtensionImportService] OpenClaw uninstaller failed:', error);
        return {
          success: false,
          failedStage,
          ...(result.timedOut ? { operationUnconfirmed: true as const } : {}),
          error: appendRecoveryFailure(error, convergenceError?.error),
          ...(command.fileLockTarget ? { fileLockTarget: command.fileLockTarget } : {}),
        };
      }

      if (fs.existsSync(installed.installPath)) {
        const convergenceError = await convergePolicy(gatewayMayNeedRestore);
        return {
          success: false,
          failedStage: PluginOperationStage.UNINSTALLING,
          error: appendRecoveryFailure(
            'OpenClaw reported success, but the extension is still installed.',
            convergenceError?.error,
          ),
        };
      }

      const convergenceError = await convergePolicy(
        wasRuntimeActive,
        wasRuntimeActive,
      );
      if (allowlistError) {
        return completedRemoval({
          failedStage: PluginOperationStage.SAVING_CONFIGURATION,
          error: appendRecoveryFailure(allowlistError, convergenceError?.error),
        });
      }
      return completedRemoval(convergenceError);
    } catch (error) {
      const failedStage = currentStage;
      const convergenceError = await convergePolicy(gatewayMayNeedRestore);
      const failure = {
        error: appendRecoveryFailure(
          error instanceof Error ? error.message : 'Failed to delete extension',
          convergenceError?.error,
        ),
        failedStage,
      };
      return removalConfirmed ? completedRemoval(failure) : { success: false, ...failure };
    }
  }

  async setEnabled(
    extensionId: string,
    enabled: boolean,
    onProgress?: OperationProgress,
  ): Promise<ExtensionToggleResult> {
    onProgress?.(PluginOperationStage.QUEUED);
    return this.runMutationExclusive(() => this.runConfigMutationExclusive(async config => {
      const connected = config && process.platform === 'win32' &&
        !this.deps.getManagedPluginIds?.().includes(extensionId)
        ? this.captureConnectedGateway() : undefined;
      if (!config || !connected)
        return this.setEnabledExclusive(extensionId, enabled, onProgress);

      const manager = this.deps.getOpenClawEngineManager();
      let installed: InstalledOpenClawExtension | undefined;
      let resumePending = false;
      try {
        if (enabled) resumePending = hasPackageMcpSuspension(manager.getConfigPath(), manager.getStateDir(), extensionId);
        else installed = await this.resolveInstalledExtension(extensionId);
      } catch {
        // Optional package discovery must not gate the existing native toggle.
      }
      if (!installed && !resumePending)
        return this.setEnabledExclusive(extensionId, enabled, onProgress);
      const owners = [extensionId];
      const suspensionId = randomUUID();
      let suspended = false;
      if (installed) {
        try {
          onProgress?.(PluginOperationStage.APPLYING_CONFIGURATION);
          suspended = await config.suspendNativeMcpData(owners, connected.isCurrent, {
            installPath: installed.installPath, suspensionId, packageOnly: true,
          });
        } catch {
          // Publication may have happened before the Gateway acknowledged it.
          const result = { success: false, failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
            error: t('extensionNativeMcpDisablePreparationFailed') };
          try { await config.restoreNativeMcpData(owners, connected.isCurrent, suspensionId); }
          catch { return { ...result, refreshWarning: true,
            error: `${result.error}\n${t('extensionNativeMcpServiceRestoreFailed')}` }; }
          return result;
        }
      }
      let stage: PluginOperationStage = PluginOperationStage.VALIDATING;
      let applied = false;
      let hotRestartRequired = false;
      const result = await this.setEnabledExclusive(extensionId, enabled, next => {
        stage = next;
        onProgress?.(next);
      }, suspended || resumePending ? {
        connectedGateway: connected,
        onNativeApplication: restartRequired => {
          hotRestartRequired = restartRequired;
          applied = !restartRequired;
        },
      } : undefined);
      if (result.operationUnconfirmed || hotRestartRequired || (result.success && !applied) ||
          (!suspended && !(resumePending && applied))) return result;
      const outcome = result.success || result.failedStage ? result : { ...result, failedStage: stage };
      onProgress?.(PluginOperationStage.APPLYING_CONFIGURATION);
      try {
        await config.restoreNativeMcpData(owners, connected.isCurrent, applied ? undefined : suspensionId);
        return { ...outcome, skipNativeMcpDataSync: true };
      } catch {
        return {
          ...outcome, refreshWarning: true, skipNativeMcpDataSync: true,
          failedStage: outcome.failedStage ?? PluginOperationStage.APPLYING_CONFIGURATION,
          error: [outcome.error, t('extensionNativeMcpServiceRestoreFailed')].filter(Boolean).join('\n'),
        };
      }
    }), false);
  }

  private async readToggleState(extensionId: string): Promise<{
    enabled: boolean;
    selectedMemorySlot?: string;
  } | undefined> {
    const installed = await this.resolveInstalledExtension(extensionId);
    if (installed && !isBundledMemorySlotProvider(extensionId)) return { enabled: installed.enabled };
    const manager = this.deps.getOpenClawEngineManager();
    if (!installed) {
      const bundled = findBundledExtensionDirectory(manager, extensionId);
      if (!bundled || readExtensionId(bundled) !== extensionId) return undefined;
    }
    const config = readJsonRecord(manager.getConfigPath());
    return {
      enabled: installed?.enabled ?? isExtensionEnabled(config, extensionId),
      selectedMemorySlot: isBundledMemorySlotProvider(extensionId) ? memorySlotForAuthoredConfig(config) : undefined,
    };
  }

  private async setEnabledExclusive(
    extensionId: string,
    enabled: boolean,
    reportProgress?: OperationProgress,
    options?: {
      stoppedPackageInstall?: true;
      connectedGateway?: ConnectedGateway;
      deferRuntimeConvergence?: (receipt: { restartRequired: boolean }) => void;
      onNativeApplication?: (restartRequired: boolean) => void;
    },
  ): Promise<ExtensionToggleResult> {
    let currentStage: PluginOperationStage = PluginOperationStage.VALIDATING;
    const onProgress: OperationProgress = stage => {
      currentStage = stage;
      reportProgress?.(stage);
    };
    onProgress?.(PluginOperationStage.VALIDATING);
    if (this.deps.getManagedPluginIds?.().includes(extensionId)) {
      return { success: false, error: 'Managed extensions cannot be changed here.' };
    }
    const manager = this.deps.getOpenClawEngineManager();
    const stoppedPackageInstall = options?.stoppedPackageInstall === true &&
      manager.isGatewayMutationInProgress?.() === true;
    // Only the private activation after a verified plain-package install may use
    // this stopped lease. Public app-companion toggles remain hot-only.
    const hotToggle = !stoppedPackageInstall && this.deps.requiresHotToggle?.(extensionId) === true;
    let dispatchGateway = options?.connectedGateway ??
      (hotToggle ? this.captureConnectedGateway() : undefined);
    const requestGateway = dispatchGateway?.request ??
      (stoppedPackageInstall || hotToggle ? undefined : this.deps.requestGateway);
    if (hotToggle && !requestGateway)
      return { success: false, error: t('extensionHotToggleUnavailable') };
    const initialPhase = manager.getStatus().phase;
    const wasRuntimeActive = initialPhase === 'running' || initialPhase === 'starting';
    let nativeSkills: string[];
    let policyDigestBefore: string | undefined;
    try {
      nativeSkills = this.deps.getNativeSkillIds?.(extensionId) ?? [];
      policyDigestBefore = this.deps.outboundHeaderPolicy?.reconcile().digest;
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    let gatewayMayNeedRestore = false;
    const convergeColdState = async (
      forceRestart = false,
      nativeMutationConfirmed = false,
    ): Promise<string | undefined> => {
      try {
        const policyDigestAfter = this.deps.outboundHeaderPolicy?.reconcile().digest;
        if (!wasRuntimeActive || (!forceRestart && policyDigestAfter === policyDigestBefore)) {
          return undefined;
        }
        let nativeRestartRequired = forceRestart &&
          (nativeMutationConfirmed || policyDigestAfter === policyDigestBefore);
        if (nativeRestartRequired) {
          onProgress?.(PluginOperationStage.APPLYING_CONFIGURATION);
          if (await this.reloadPluginAfterMutation('plugins.refresh')) nativeRestartRequired = false;
        }
        if (!nativeRestartRequired && policyDigestAfter === policyDigestBefore) return undefined;
        onProgress?.(PluginOperationStage.RESTARTING_GATEWAY);
        const status = await this.restartGatewayAfterMutation(
          nativeRestartRequired ? 'extension-status-change' : 'extension-network-policy-change',
          nativeRestartRequired && policyDigestAfter !== policyDigestBefore
            ? { networkPolicyChanged: true } : undefined,
        );
        return status.phase === 'running' || status.deferred
          ? undefined
          : status.message ||
              'Extension status changed, but the OpenClaw Gateway failed to restart.';
      } catch (error) {
        return error instanceof Error
          ? error.message
          : 'Extension status changed, but the OpenClaw Gateway failed to restart.';
      }
    };
    const savedToggleFailure = (error: string, failedStage = currentStage): ExtensionToggleResult =>
      ({ success: false, settingSaved: true, failedStage, error });
    if (requestGateway) {
      let acknowledgingCapabilities = false;
      let settingSaved = false;
      let responseFailure: unknown;
      try {
        const stage = enabled ? PluginOperationStage.ENABLING : PluginOperationStage.DISABLING;
        onProgress(stage);
        const params = { pluginId: extensionId, enabled };
        const requestOptions: GatewayRequestOptions = { timeoutMs: NATIVE_PLUGIN_RUNTIME_MUTATION_TIMEOUT_MS };
        const admissionProgress = {
          onAdmissionWait: () => onProgress(PluginOperationStage.QUEUED),
          onAdmissionResume: () => onProgress(stage),
        };
        // The ordinary Gateway request can connect on demand. Capture its
        // connection at dispatch so the acknowledgment cannot move to a new owner.
        const assertBeforeSend = !dispatchGateway && this.deps.getConnectedGatewayClient
          ? () => { dispatchGateway = this.captureConnectedGateway(); }
          : undefined;
        const response = await this.requestPluginMutation<NativeToggleReceipt>(
          'plugins.setEnabled',
          params,
          assertBeforeSend ? { ...requestOptions, assertBeforeSend } : requestOptions,
          admissionProgress,
          requestGateway,
        ).catch(error => {
          const acknowledgeCapabilities = enabled ? readEnableAcknowledgment(error, extensionId) : undefined;
          if (!acknowledgeCapabilities || (!dispatchGateway && this.deps.getConnectedGatewayClient)) {
            throw error;
          }
          acknowledgingCapabilities = true;
          // Use the exact token from this refusal on the same connection.
          return this.requestPluginMutation<NativeToggleReceipt>(
            'plugins.setEnabled',
            { ...params, acknowledgeCapabilities },
            requestOptions,
            admissionProgress,
            dispatchGateway?.request ?? requestGateway,
          );
        }).catch((error): undefined => {
          if (isGatewayUnavailableError(error) && !isGatewayMutationNotSent(error) &&
              (!isRecord(error) || !('gatewayCode' in error))) {
            responseFailure = error;
            return undefined;
          }
          throw error;
        });
        const receipt = response?.ok === true && typeof response.restartRequired === 'boolean'
          ? response : undefined;
        let followupGateway = requestGateway;
        if (!receipt) {
          if (dispatchGateway) onProgress(PluginOperationStage.CONFIRMING);
          if (!dispatchGateway ||
              !await this.readAppliedToggle(dispatchGateway, extensionId, enabled, !!options?.connectedGateway))
            return {
              success: false,
              operationUnconfirmed: true,
              error: responseFailure ? extensionTransportError(responseFailure) : t('extensionToggleReceiptInvalid'),
            };
          followupGateway = dispatchGateway.request;
        }
        settingSaved = true;
        const refreshCatalog = enabled && receiptSelectsMemorySlot(receipt, extensionId);
        const restartRequired = receipt?.restartRequired ?? false;
        if (hotToggle && restartRequired) {
          options?.onNativeApplication?.(true);
          return savedToggleFailure(t('extensionHotToggleRestartRequired'), PluginOperationStage.APPLYING_CONFIGURATION);
        }
        options?.deferRuntimeConvergence?.({ restartRequired });
        let skillSyncError: string | undefined;
        if ((this.deps.getNativeSkillIds?.(extensionId)?.length ?? 0) > 0) {
          // A skills.* mutation invalidates persisted session skill snapshots even
          // when native filesystem watching is disabled. The extension owns this skill.
          onProgress(PluginOperationStage.APPLYING_CONFIGURATION);
          try {
            await this.syncExtensionSkills(extensionId, enabled, true, followupGateway);
            if (hotToggle) await this.waitForHotSkillApplication(nativeSkills, enabled, followupGateway);
          } catch {
            skillSyncError = t('extensionSkillSyncFailed');
          }
        }
        const policyDigestAfter = this.deps.outboundHeaderPolicy?.reconcile().digest;
        const networkPolicyChanged = policyDigestAfter !== policyDigestBefore;
        const needsNetworkConvergence = networkPolicyChanged &&
          (!hotToggle || !manager.canReuseGatewayNetworkEnvironment?.());
        if (!options?.deferRuntimeConvergence && (restartRequired || needsNetworkConvergence)) {
          onProgress?.(PluginOperationStage.RESTARTING_GATEWAY);
          try {
            const status = await this.restartGatewayAfterMutation(
              restartRequired ? 'extension-status-change' : 'extension-network-policy-change',
              restartRequired && networkPolicyChanged ? { networkPolicyChanged: true } : undefined,
            );
            if (status.phase !== 'running' && !status.deferred) {
              return savedToggleFailure(status.message || t('extensionToggleRecoveryFailed'));
            }
            if (status.deferred && networkPolicyChanged && !skillSyncError) {
              return {
                success: true,
                warnings: [...(receipt?.warnings ?? []), t('extensionNetworkPolicyRecoveryPending')],
                ...(refreshCatalog ? { refreshCatalog: true as const } : {}),
              };
            }
          } catch (error) {
            return savedToggleFailure(error instanceof Error ? error.message : t('extensionToggleRecoveryFailed'));
          }
        }
        if (!restartRequired) options?.onNativeApplication?.(false);
        return skillSyncError
          ? savedToggleFailure(skillSyncError, PluginOperationStage.APPLYING_CONFIGURATION)
          : {
              success: true,
              warnings: receipt?.warnings,
              ...(refreshCatalog ? { refreshCatalog: true as const } : {}),
              ...(!networkPolicyChanged && receipt && isBundledToggleWithoutMcpData(manager, extensionId, receipt)
                ? { skipNativeMcpDataSync: true as const }
                : {}),
            };
      } catch (error) {
        if (settingSaved) return savedToggleFailure(
          error instanceof Error ? error.message : t('extensionToggleRecoveryFailed'),
          PluginOperationStage.APPLYING_CONFIGURATION,
        );
        if (isGatewayUnavailableError(error)) {
          if (isRecord(error) && 'gatewayCode' in error)
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Failed to update plugin status',
            };
          if (!isGatewayMutationNotSent(error))
            return {
              success: false,
              error: extensionTransportError(error),
              operationUnconfirmed: true,
            };
          if (hotToggle || options?.connectedGateway || acknowledgingCapabilities)
            return { success: false, error: t('extensionHotToggleUnavailable') };
          // Only proof that dispatch never started permits the offline mutation.
          gatewayMayNeedRestore = wasRuntimeActive;
        } else {
          return {
            success: false,
            error:
              readNativePluginBusyMessage(error) ??
              (error instanceof Error ? error.message : 'Failed to update plugin status'),
          };
        }
      }
    }
    const previous = await this.readToggleState(extensionId);
    if (previous === undefined) return { success: false, error: 'Extension is not installed.' };
    const selectingMemorySlot = enabled && isBundledMemorySlotProvider(extensionId);
    if (previous.enabled === enabled && (!selectingMemorySlot || previous.selectedMemorySlot === extensionId)) {
      if ((this.deps.getNativeSkillIds?.(extensionId)?.length ?? 0) > 0) {
        try {
          await this.syncExtensionSkills(extensionId, enabled, false);
        } catch {
          return { success: false, error: t('extensionSkillSyncFailed') };
        }
      }
      const convergenceError = await convergeColdState(gatewayMayNeedRestore);
      return convergenceError ? { success: false, error: convergenceError } : { success: true };
    }
    try {
      onProgress(PluginOperationStage.PREPARING_RUNTIME);
      const cli = await manager.buildCliEnvironment();
      if (enabled) {
        updateExtensionAllowlist(
          manager.getConfigPath(),
          extensionId,
          'add',
          this.deps.getManagedPluginIds?.() ?? [],
          true,
        );
      }
      onProgress?.(enabled ? PluginOperationStage.ENABLING : PluginOperationStage.DISABLING);
      const result = await this.runCommand(
        requireOpenClawCliExecutable(cli.env),
        [cli.openclawEntry, 'plugins', enabled ? 'enable' : 'disable', extensionId,
          ...(enabled ? ['--accept-capabilities'] : [])],
        {
          cwd: cli.runtimeRoot,
          env: {
            ...cli.env,
            OPENCLAW_HOME: manager.getBaseDir(),
            ELECTRON_RUN_AS_NODE: '1',
          },
          successPattern: OPENCLAW_TOGGLE_SUCCESS_PATTERN,
        },
      );
      if (result.exitCode !== 0) {
        const error = formatCommandError(result);
        console.error('[OpenClawExtensionImportService] Plugin status update failed:', error);
        const convergenceError = await convergeColdState(gatewayMayNeedRestore);
        return {
          success: false,
          failedStage: enabled ? PluginOperationStage.ENABLING : PluginOperationStage.DISABLING,
          ...(result.timedOut ? { operationUnconfirmed: true as const } : {}),
          error: appendRecoveryFailure(error, convergenceError),
        };
      }

      onProgress?.(PluginOperationStage.CONFIRMING);
      const updated = await this.readToggleState(extensionId);
      if (updated?.enabled !== enabled ||
          (selectingMemorySlot && updated.selectedMemorySlot !== undefined && updated.selectedMemorySlot !== extensionId)) {
        const convergenceError = await convergeColdState(gatewayMayNeedRestore);
        return {
          success: false,
          failedStage: PluginOperationStage.CONFIRMING,
          error: appendRecoveryFailure(
            `OpenClaw did not ${enabled ? 'enable' : 'disable'} the extension. Check the global plugin policy, allowlist, and denylist.`,
            convergenceError,
          ),
        };
      }

      if (nativeSkills.length > 0) await this.syncExtensionSkills(extensionId, enabled, false);
      const convergenceError = await convergeColdState(wasRuntimeActive, true);
      return convergenceError
        ? { success: false, error: convergenceError }
        : { success: true, ...(selectingMemorySlot ? { refreshCatalog: true as const } : {}) };
    } catch (error) {
      const failedStage = currentStage;
      const convergenceError = await convergeColdState(gatewayMayNeedRestore);
      return {
        success: false,
        failedStage,
        error: appendRecoveryFailure(
          error instanceof Error ? error.message : 'Failed to update extension status',
          convergenceError,
        ),
      };
    }
  }

  async importPath(
    sourcePath: string,
    onProgress?: (progress: ExtensionInstallProgress) => void,
    options?: ExtensionImportOptions,
  ): Promise<CommittedExtensionImportResult> {
    options?.onOperationProgress?.(PluginOperationStage.QUEUED);
    return this.runMutationExclusive(() =>
      this.importPathExclusive(sourcePath, onProgress, options),
      !options?.applyPackageMutation,
    );
  }

  private inspectNetworkPolicy(
    directory: string,
    location: typeof NETWORK_POLICY_LOCATION[keyof typeof NETWORK_POLICY_LOCATION],
  ): void {
    try {
      this.deps.outboundHeaderPolicy?.inspectExtension(directory);
    } catch (error) {
      throw new Error(t('networkPolicyInspectionFailed')
        .replace('{location}', t(location))
        .replace('{reason}', () => error instanceof Error && error.message
          ? error.message : t('networkPolicyInspectionReasonUnavailable')));
    }
  }

  private async importPathExclusive(
    sourcePath: string,
    onProgress?: (progress: ExtensionInstallProgress) => void,
    options?: ExtensionImportOptions,
  ): Promise<CommittedExtensionImportResult> {
    let temporaryDirectory: string | null = null;
    let cleanupInstallSource: (() => Promise<void>) | undefined;
    let cleanupArchiveSource: (() => Promise<void>) | undefined;
    let frozenArchivePath: string | undefined;
    let installSourceInFlight = false;
    let retainedInstallSourcePath: string | undefined;
    let extensionId: string | undefined;
    let installationAttempted = false;
    let installationCommitted = false;
    let runtimeResponseIncomplete = false;
    let installationPath: string | undefined;
    let currentStage: ExtensionImportStage = 'preparing';
    let currentOperationStage: PluginOperationStage | undefined;
    const reportOperationProgress = (stage: PluginOperationStage): void => {
      currentOperationStage = stage;
      options?.onOperationProgress?.(stage);
    };
    const committedOperationFailure = (): Pick<
      CommittedExtensionImportResult,
      'operationFailedStage'
    > =>
      installationCommitted &&
      currentOperationStage &&
      currentOperationStage !== toPluginOperationStage(currentStage)
        ? { operationFailedStage: currentOperationStage }
        : {};
    const reportProgress = (stage: ExtensionImportStage, percent: number): void => {
      currentStage = stage;
      currentOperationStage = toPluginOperationStage(stage) ?? currentOperationStage;
      onProgress?.({ stage, percent });
    };
    const failedImport = (error: unknown): CommittedExtensionImportResult => ({
      success: false,
      ...(installationAttempted ? { extensionId } : {}),
      ...(installationCommitted ? { installationCommitted: true as const } : {}),
      ...(installationPath ? { installPath: installationPath } : {}),
      ...(installSourceInFlight ? { installSourceInUse: true as const } : {}),
      ...(runtimeResponseIncomplete ? { operationUnconfirmed: true as const } : {}),
      error:
        readNativePluginBusyMessage(error) ??
        (error instanceof Error ? error.message : 'Failed to import extension'),
      failedStage: currentStage,
      ...committedOperationFailure(),
    });
    try {
      reportProgress('preparing', 5);
      const normalizedSourcePath = path.resolve(sourcePath);
      const stats = fs.statSync(normalizedSourcePath);
      let pluginDirectory: string;

      if (stats.isDirectory()) {
        reportProgress('validating', 25);
        pluginDirectory = normalizedSourcePath;
      } else if (stats.isFile() && isSupportedArchive(normalizedSourcePath)) {
        reportProgress('extracting', 15);
        if (options?.applyPackageMutation) {
          const archive = await prepareExtensionInstallArchive(normalizedSourcePath);
          frozenArchivePath = archive.file;
          cleanupArchiveSource = archive.cleanup;
        }
        const archivePath = frozenArchivePath ?? normalizedSourcePath;
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-extension-import-'));
        const lowerPath = archivePath.toLowerCase();
        if (lowerPath.endsWith('.zip')) {
          await extractZipSafely(archivePath, temporaryDirectory);
        } else {
          await tar.extract({
            file: archivePath,
            cwd: temporaryDirectory,
            preservePaths: false,
            strict: true,
          });
          assertNoSymbolicLinks(temporaryDirectory);
        }
        reportProgress('validating', 25);
        pluginDirectory = resolveExtractedPluginDirectory(temporaryDirectory);
      } else {
        return {
          success: false,
          error:
            'Select an OpenClaw extension folder or a supported archive (.zip, .tar, .tar.gz, .tgz).',
          failedStage: currentStage,
        };
      }

      assertNativeExtensionDirectory(pluginDirectory);
      extensionId = validateNativePluginDirectory(pluginDirectory);
      this.inspectNetworkPolicy(pluginDirectory, NETWORK_POLICY_LOCATION.SOURCE);

      reportProgress('preparing_runtime', 35);
      const manager = this.deps.getOpenClawEngineManager();
      const cli = await manager.buildCliEnvironment();
      let installSourcePath = frozenArchivePath ?? normalizedSourcePath;
      if (stats.isDirectory() || options?.applyPackageMutation) {
        const installSource = await prepareExtensionInstallSource(pluginDirectory, cli.runtimeRoot,
          options?.applyPackageMutation ? {
            snapshot: true,
            ...(temporaryDirectory ? { reuseOwnedDirectory: true } : {}),
          } : undefined);
        cleanupInstallSource = installSource.cleanup;
        if (installSource.directory !== pluginDirectory || options?.applyPackageMutation) {
          installSourcePath = frozenArchivePath ?? installSource.directory;
          retainedInstallSourcePath = installSourcePath;
        }
        if (installSource.directory !== pluginDirectory) {
          pluginDirectory = installSource.directory;
          extensionId = validateNativePluginDirectory(pluginDirectory);
          this.inspectNetworkPolicy(pluginDirectory, NETWORK_POLICY_LOCATION.PREPARED);
        }
      }
      // Discovery can name a multi-entry package's children differently from
      // its on-disk manifest owner. Keep the exact owner for directory checks.
      const installOwnerId = extensionId;
      const multipleRuntimeEntries = hasMultipleRuntimeEntries(pluginDirectory);
      let artifactPluginIds = extensionId ? [extensionId] : [];
      if (multipleRuntimeEntries) {
        artifactPluginIds = await readExtensionArtifactPluginIds(manager, pluginDirectory);
        extensionId = artifactPluginIds[0];
      }
      const appCompanion = fs.existsSync(path.join(pluginDirectory, 'app', 'app.artifact.json'));
      const installArgs = [
        cli.openclawEntry,
        'plugins',
        'install',
        installSourcePath,
        '--force',
        '--accept-capabilities',
      ];
      const installEnv = {
        ...cli.env,
        // Keep OpenClaw's one-time legacy migration isolated from a standalone
        // OpenClaw installation in the user's home directory.
        OPENCLAW_HOME: manager.getBaseDir(),
        ELECTRON_RUN_AS_NODE: '1',
        NPM_CONFIG_FETCH_RETRIES: '0',
        NPM_CONFIG_FETCH_TIMEOUT: '15000',
        npm_config_fetch_retries: '0',
        npm_config_fetch_timeout: '15000',
      };
      const stateDir =
        typeof cli.env.OPENCLAW_STATE_DIR === 'string' && cli.env.OPENCLAW_STATE_DIR
          ? cli.env.OPENCLAW_STATE_DIR
          : typeof manager.getStateDir === 'function'
            ? manager.getStateDir()
            : manager.getBaseDir();
      const extensionsRoot = path.join(stateDir, 'extensions');
      const installedPath = installOwnerId
        ? findInstalledExtensionPath(extensionsRoot, installOwnerId)
        : undefined;
      const preserveActivation = options?.preserveActivation || !!installedPath;
      if (preserveActivation || appCompanion) installArgs.push('--no-enable');
      const defaultTargetPath = installOwnerId
        ? path.join(extensionsRoot, installOwnerId)
        : extensionsRoot;
      const targetPath =
        installedPath && isPathWithinDirectory(extensionsRoot, installedPath)
          ? installedPath
          : isPathWithinDirectory(extensionsRoot, defaultTargetPath)
            ? defaultTargetPath
            : extensionsRoot;
      const configPath =
        typeof manager.getConfigPath === 'function'
          ? manager.getConfigPath()
          : path.join(stateDir, 'openclaw.json');
      let restoreManagedMcp: ((confirmed: boolean) => Promise<boolean>) | undefined;
      let gatewayAppliedRuntime = false;
      const performInstall = async (
        mode?: ExtensionPackageLifecycleMode,
        config?: ExtensionConfigMutationContext,
        previousPluginIds: readonly string[] = [],
      ): Promise<CommittedExtensionImportResult> => {
        try {
          const hotGateway = mode === ExtensionPackageLifecycleMode.HOT
            ? this.captureConnectedGateway() : undefined;
          const requestGateway = hotGateway?.request;
          if (
            (mode === ExtensionPackageLifecycleMode.STOPPED && manager.isGatewayMutationInProgress?.() !== true) ||
            (mode === ExtensionPackageLifecycleMode.HOT && !requestGateway)
          ) {
            throw new Error(t('extensionInstallMutationUnavailable'));
          }
          const onlineReplacement = !!hotGateway && previousPluginIds.length > 0;
          const initialPhase = manager.getStatus().phase;
          const wasRuntimeActive = initialPhase === 'running' || initialPhase === 'starting';
          const networkPolicyDigestBeforeInstall = this.deps.outboundHeaderPolicy?.reconcile().digest;
          const finishOnlineReplacement = (runtimeNeedsRestart: boolean, networkPolicyChanged: boolean): boolean => {
            if (!onlineReplacement) return false;
            const policyNeedsRestart = networkPolicyChanged && !manager.canReuseGatewayNetworkEnvironment();
            if (!runtimeNeedsRestart && !policyNeedsRestart) return true;
            reportOperationProgress(PluginOperationStage.APPLYING_CONFIGURATION);
            if (policyNeedsRestart && restoreManagedMcp) {
              restoreManagedMcp = undefined;
              throw new Error(t('extensionOnlineUpdatePolicyPending'));
            }
            throw new Error(t('extensionOnlineUpdateRequiresRestart'));
          };
          const convergeNetworkPolicyFailClosed = async (): Promise<void> => {
            if (!this.deps.outboundHeaderPolicy) return;
            const snapshot = this.deps.outboundHeaderPolicy.reconcile();
            const phase = manager.getStatus().phase;
            if (
              (wasRuntimeActive || phase === 'running' || phase === 'starting') &&
              snapshot.digest !== networkPolicyDigestBeforeInstall
            ) {
              if (finishOnlineReplacement(false, true)) return;
              reportOperationProgress(PluginOperationStage.RESTARTING_GATEWAY);
              const status = await this.restartGatewayAfterMutation('extension-network-policy-change');
              if (status.phase !== 'running' && !status.deferred) {
                throw new Error(
                  status.message ||
                    'Extension network policy changed, but the Gateway failed to restart.',
                );
              }
            }
          };
          if (appCompanion && !installedPath && extensionId) {
            // First installation stays disabled until explicitly enabled. Updates
            // leave the saved activation and compatible config to Native.
            updateExtensionAllowlist(
              manager.getConfigPath(), extensionId, 'add',
              this.deps.getManagedPluginIds?.() ?? [], true,
            );
          }
          let allowlistError = '';
          let gatewayRestartRequired = false;
          const confirmInstalledIdentity = async (): Promise<void> => {
            reportOperationProgress(PluginOperationStage.CONFIRMING);
            if (installOwnerId)
              installationPath = findInstalledExtensionPath(extensionsRoot, installOwnerId);
            if (!multipleRuntimeEntries) return;
            if (!gatewayAppliedRuntime) extensionId = undefined;
            // The successful native receipt names a child; persistence errors and
            // cold CLI installs can name the package owner. Normalize only through
            // the native package resolver, never a child-ID naming convention.
            const local = this.listInstalled();
            const packages = await this.readPackageOwnership(local);
            const owner = packages.find(
              owner =>
                owner.ownerId === installOwnerId &&
                installationPath &&
                sameInstallPath(owner.installPath, installationPath),
            );
            if (!owner) {
              if (!gatewayAppliedRuntime) extensionId = undefined;
              throw new Error(t('extensionPackageOwnershipUnconfirmed'));
            }
            extensionId = owner.pluginIds[0];
          };
          reportProgress('installing', 45);
          if (hasRuntimeDependencies(pluginDirectory)) {
            reportProgress('installing_dependencies', 55);
          }
          if (config && hotGateway && onlineReplacement) {
            const { isCurrent } = hotGateway;
            const suspensionId = randomUUID();
            restoreManagedMcp = confirmed => config.restoreNativeMcpData(
              previousPluginIds, isCurrent, confirmed ? undefined : suspensionId);
            try {
              if (!await config.suspendNativeMcpData(previousPluginIds, isCurrent, { installPath: installedPath, suspensionId }))
                restoreManagedMcp = undefined;
            } catch {
              throw new Error(t('extensionNativeMcpUpdatePreparationFailed'));
            }
          }
          installationAttempted = true;
          const command = await this.runDirectoryCommand(targetPath, async () => {
            installSourceInFlight = true;
            if (requestGateway) {
              try {
                const installed = await this.requestPluginMutation<{
                  ok: boolean;
                  plugin: { id: string };
                  restartRequired: boolean;
                  runtime?: { generation: number; pluginIds: string[] };
                }>(
                  'plugins.install',
                  {
                    source: 'local',
                    path: installSourcePath,
                    mode: 'update',
                    ...(preserveActivation || appCompanion ? { enable: false } : {}),
                  },
                  { timeoutMs: GATEWAY_PACKAGE_MUTATION_TIMEOUT_MS },
                  {
                    onAdmissionWait: () => reportOperationProgress(PluginOperationStage.QUEUED),
                    onAdmissionResume: () => reportOperationProgress(PluginOperationStage.INSTALLING),
                  },
                  requestGateway,
                );
                if (installed?.ok !== true) {
                  throw new Error(t('extensionInstallReceiptInvalid'));
                }
                installSourceInFlight = false;
                installationCommitted = true;
                reportOperationProgress(PluginOperationStage.CONFIRMING);
                if (
                  typeof installed.plugin?.id !== 'string' ||
                  !installed.plugin.id ||
                  typeof installed.restartRequired !== 'boolean' ||
                  !Number.isInteger(installed.runtime?.generation) ||
                  !Array.isArray(installed.runtime?.pluginIds) ||
                  !installed.runtime.pluginIds.includes(installed.plugin.id)
                ) {
                  runtimeResponseIncomplete = true;
                  try {
                    await confirmInstalledIdentity();
                  } catch (error) {
                    throw new Error(
                      appendRecoveryFailure(t('extensionInstallReceiptIncomplete'),
                        error instanceof Error ? error.message : t('extensionFollowupFailureReasonUnavailable')),
                      { cause: error },
                    );
                  }
                  throw new Error(t('extensionInstallReceiptIncomplete'));
                }
                extensionId = installed.plugin.id;
                gatewayAppliedRuntime = true;
                gatewayRestartRequired = installed.restartRequired;
                return { exitCode: 0, stdout: '', stderr: '' };
              } catch (error) {
                const details = isRecord(error) && isRecord(error.details) ? error.details : undefined;
                const persistence =
                  details && isRecord(details.persistence) ? details.persistence : undefined;
                if (persistence?.operation === 'install' && typeof persistence.pluginId === 'string') {
                  installationCommitted = true;
                  extensionId = persistence.pluginId;
                  installSourceInFlight = false;
                  await confirmInstalledIdentity();
                } else if (
                  isGatewayMutationNotSent(error) ||
                  (isRecord(error) && typeof error.gatewayCode === 'string') ||
                  details?.pluginInstallRejected === true
                ) {
                  installSourceInFlight = false;
                } else if (installSourceInFlight && isGatewayUnavailableError(error)) {
                  throw new Error(extensionTransportError(error), { cause: error });
                }
                // A lost reply can follow a committed installation. Never repeat it
                // through the CLI or infer completion from the requested state.
                throw error;
              }
            }
            const result = await this.runCommand(requireOpenClawCliExecutable(cli.env), installArgs, {
              cwd: cli.runtimeRoot,
              env: installEnv,
              successPattern: createInstallSuccessPattern(extensionId),
              onOutput: output => {
                if (
                  currentStage === 'installing' &&
                  /installing plugin dependencies|npm (?:install|exec)|omit=dev|node_modules/i.test(
                    output,
                  )
                ) {
                  reportProgress('installing_dependencies', 65);
                }
              },
            });
            // A failed/terminated CLI can have lost the Gateway's response while its
            // native lifecycle is still reading this source. Retain that one-shot
            // copy on unknown outcomes; never remove it or replay the install.
            installSourceInFlight = !result.nativeReceiptObserved &&
              (result.exitCode !== 0 || result.timedOut === true);
            if (
              result.exitCode === 0 &&
              extensionId &&
              !this.deps.requestGateway &&
              !preserveActivation &&
              !appCompanion
            ) {
              try {
                updateExtensionAllowlist(
                  configPath,
                  extensionId,
                  'add',
                  this.deps.getManagedPluginIds?.() ?? [],
                );
              } catch (error) {
                allowlistError = error instanceof Error ? error.message : String(error);
              }
            }
            return result;
          }, {
            preflightLockCheck: false,
            canOfferFileLock: () => !!requestGateway && !installationCommitted &&
              !installSourceInFlight && installedPath === targetPath,
          });
          const result = command.result;
          if (result.exitCode !== 0) {
            let error = command.error ?? formatCommandError(result);
            const classifiedFailureStage = inferInstallerFailureStage(result);
            const failedStage = classifiedFailureStage ?? currentStage;
            if (result.nativeReceiptObserved) installationCommitted = true;
            if (installationCommitted) {
              try {
                await confirmInstalledIdentity();
              } catch (confirmationError) {
                error = appendRecoveryFailure(error,
                  confirmationError instanceof Error ? confirmationError.message :
                    t('extensionFollowupFailureReasonUnavailable'));
              }
            }
            // Explicit native packaging/dependency diagnostics take precedence over
            // later confirmation; otherwise retain the actual post-commit phase.
            const operationFailure = classifiedFailureStage ? {} : committedOperationFailure();
            try {
              await convergeNetworkPolicyFailClosed();
            } catch (recoveryError) {
              error = appendRecoveryFailure(error,
                recoveryError instanceof Error ? recoveryError.message :
                  t('extensionFollowupFailureReasonUnavailable'));
            }
            console.error(
              '[OpenClawExtensionImportService] OpenClaw installer failed:',
              error,
            );
            return {
              success: false,
              extensionId,
              error,
              failedStage,
              ...(installationCommitted ? { installationCommitted: true as const } : {}),
              ...(installationPath ? { installPath: installationPath } : {}),
              ...(installSourceInFlight ? { installSourceInUse: true as const } : {}),
              ...(command.fileLockTarget ? { fileLockTarget: command.fileLockTarget } : {}),
              ...operationFailure,
            };
          }
          installationCommitted = true;
          await confirmInstalledIdentity();

          let runtimeConvergence: Promise<void> | undefined;
          const convergeInstalledRuntime = (): Promise<void> => {
            runtimeConvergence ??= (async () => {
              const networkPolicyChanged = this.deps.outboundHeaderPolicy
                ? this.deps.outboundHeaderPolicy.reconcile().digest !== networkPolicyDigestBeforeInstall
                : false;
              const cliAppliedRuntime = gatewayAppliedRuntime ||
                createInstallSuccessPattern(extensionId, true)?.test(result.stdout);
              const phase = manager.getStatus().phase;
              if (!(wasRuntimeActive || phase === 'running' || phase === 'starting')) return;
              let nativeRestartRequired = gatewayRestartRequired;
              if (!nativeRestartRequired && !cliAppliedRuntime) {
                reportOperationProgress(PluginOperationStage.APPLYING_CONFIGURATION);
                nativeRestartRequired = !extensionId ||
                  !await this.reloadPluginAfterMutation('plugins.reload', extensionId);
              }
              if (finishOnlineReplacement(nativeRestartRequired, networkPolicyChanged) ||
                  (!nativeRestartRequired && (!networkPolicyChanged || manager.canReuseGatewayNetworkEnvironment?.()))) {
                return;
              }
              reportProgress('restarting_gateway', 90);
              const reason = nativeRestartRequired ? 'extension-import' : 'extension-network-policy-change';
              const status = await (nativeRestartRequired && networkPolicyChanged
                ? this.restartGatewayAfterMutation(reason, { networkPolicyChanged: true })
                : this.restartGatewayAfterMutation(reason));
              if (status.phase !== 'running' && !status.deferred) throw new Error(
                status.message || 'Extension installed, but the OpenClaw Gateway failed to restart.',
              );
            })();
            return runtimeConvergence;
          };
          if (extensionId && this.deps.outboundHeaderPolicy) {
            if (!installationPath) {
              await convergeInstalledRuntime();
              return {
                success: false,
                extensionId,
                error: 'Extension installed, but its canonical install path could not be verified.',
                installationCommitted: true,
                failedStage: currentStage,
                operationFailedStage: PluginOperationStage.CONFIRMING,
              };
            }
            reportOperationProgress(PluginOperationStage.VALIDATING);
            try {
              this.inspectNetworkPolicy(installationPath, NETWORK_POLICY_LOCATION.INSTALLED);
            } catch (error) {
              await convergeInstalledRuntime();
              return {
                success: false,
                extensionId,
                error:
                  error instanceof Error
                    ? error.message
                    : 'The installed Extension network policy is invalid.',
                installationCommitted: true,
                installPath: installationPath,
                failedStage: currentStage,
                operationFailedStage: PluginOperationStage.VALIDATING,
              };
            }
          }

          // A native install may preserve an earlier disable or save a new disable
          // because required setup is missing. Submit the fresh market activation
          // intent through native validation so either condition is reported honestly.
          const activateInstalledPluginIds =
            options?.enableOnFirstInstall && !preserveActivation && !appCompanion
              ? artifactPluginIds : [];
          for (const pluginId of activateInstalledPluginIds) {
            const savedConfig = readJsonRecord(configPath);
            const plugins = isRecord(savedConfig.plugins) ? savedConfig.plugins : {};
            const entries = isRecord(plugins.entries) ? plugins.entries : {};
            const entry = entries[pluginId];
            if (!isRecord(entry) || entry.enabled !== false) continue;
            const activated = await this.setEnabledExclusive(
              pluginId,
              true,
              reportOperationProgress,
              {
                stoppedPackageInstall: true,
                ...(hotGateway
                  ? {
                      connectedGateway: hotGateway,
                      deferRuntimeConvergence: (receipt: { restartRequired: boolean }) => {
                        gatewayRestartRequired ||= receipt.restartRequired;
                      },
                    } : {}),
              },
            );
            if (!activated.success) {
              const failedOperation = committedOperationFailure();
              const failedStage = currentStage;
              let error = activated.error || 'Extension installed, but it could not be enabled.';
              try {
                await convergeInstalledRuntime();
              } catch (recoveryError) {
                error = recoveryError instanceof Error
                  ? appendRecoveryFailure(error, recoveryError.message)
                  : `${error}\n${t('extensionPackageRecoveryFailed')}`;
              }
              return {
                success: false,
                extensionId,
                error,
                installationCommitted: true,
                ...(activated.operationUnconfirmed ? { operationUnconfirmed: true as const } : {}),
                ...(installationPath ? { installPath: installationPath } : {}),
                failedStage,
                ...failedOperation,
                ...(activated.failedStage ? { operationFailedStage: activated.failedStage } : {}),
              };
            }
          }
          await convergeInstalledRuntime();

          if (allowlistError) {
            return {
              success: false,
              extensionId,
              error: `Extension installed, but it could not be added to the plugin allowlist: ${allowlistError}`,
              installationCommitted: true,
              ...(installationPath ? { installPath: installationPath } : {}),
              failedStage: currentStage,
              operationFailedStage: PluginOperationStage.SAVING_CONFIGURATION,
            };
          }

          reportProgress('completed', 100);
          return {
            success: true,
            extensionId,
            ...(installationPath ? { installPath: installationPath } : {}),
          };
        } catch (error) {
          return failedImport(error);
        }
      };
      const { applyPackageMutation, onInstalled } = options ?? {};
      if (!applyPackageMutation) return await performInstall();
      const installedPackages = installedPath
        ? await this.readPackageOwnership(this.listInstalled()) : [];
      const existingPackage = installedPackages.find(owner =>
        owner.ownerId === installOwnerId && installedPath &&
          sameInstallPath(owner.installPath, installedPath));
      const nativePluginIds = [...new Set([
        ...artifactPluginIds,
        ...(installOwnerId ? [installOwnerId] : []),
        ...(existingPackage?.pluginIds ?? []),
      ])];
      const previousPluginIds = installedPath && installOwnerId
        ? [...new Set([installOwnerId, ...(existingPackage?.pluginIds ?? [])])] : [];
      let mode: ExtensionPackageLifecycleMode = ExtensionPackageLifecycleMode.HOT;
      let config: ExtensionConfigMutationContext | undefined;
      return await installExtensionPackage(async () => {
        const result = await performInstall(mode, config, previousPluginIds);
        const restore = !installSourceInFlight && (!installationCommitted || gatewayAppliedRuntime)
          ? restoreManagedMcp : undefined;
        let restoreError: string | undefined;
        // A definitive refusal can resume the old service. A successful runtime
        // receipt can project the new definition, including native enablement.
        if (restore) {
          reportOperationProgress(PluginOperationStage.APPLYING_CONFIGURATION);
          try { await restore(gatewayAppliedRuntime); }
          catch (error) {
            const detail = sanitizeInstallationFailureReason(
              error instanceof Error ? error.message : undefined, [], { preserveLocalPaths: true },
            );
            restoreError = [t('extensionNativeMcpServiceRestoreFailed'), detail].filter(Boolean).join('\n');
          }
        }
        const installed = onInstalled ? await onInstalled(result) : result;
        if (!restore) return installed;
        return {
          ...installed,
          nativeMcpDataSyncAttempted: true,
          ...(restoreError ? {
            refreshWarning: true,
            ...(installed.success ? { operationFailedStage: PluginOperationStage.APPLYING_CONFIGURATION } : {}),
            error: [installed.error, restoreError].filter(Boolean).join('\n'),
          } : {}),
        };
      }, operation => applyPackageMutation({
        nativePluginIds,
        ...(targetPath !== extensionsRoot ? { installPath: targetPath } : {}),
        sourceDirectory: pluginDirectory,
      }, selectedMode => {
        return this.runConfigMutationExclusive(context => {
          mode = selectedMode;
          config = context;
          return operation();
        });
      }));
    } catch (error) {
      return failedImport(error);
    } finally {
      try {
        if (installSourceInFlight && retainedInstallSourcePath) {
          console.warn(
            '[OpenClawExtensionImportService] Retaining install source after an unconfirmed native outcome:',
            retainedInstallSourcePath,
          );
        } else {
          const cleanup = await Promise.allSettled([
            cleanupInstallSource?.(), cleanupArchiveSource?.(),
          ]);
          for (const result of cleanup) {
            if (result.status === 'rejected') console.warn(
              '[OpenClawExtensionImportService] Failed to clean temporary install source:',
              result.reason,
            );
          }
        }
      } catch (error) {
        console.warn(
          '[OpenClawExtensionImportService] Failed to clean temporary install source:',
          error,
        );
      }
      if (temporaryDirectory && !installSourceInFlight) {
        try {
          fs.rmSync(temporaryDirectory, {
            recursive: true,
            force: true,
            maxRetries: process.platform === 'win32' ? 5 : 0,
            retryDelay: process.platform === 'win32' ? 200 : 0,
          });
        } catch (error) {
          console.warn(
            '[OpenClawExtensionImportService] Failed to clean temporary directory:',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }
}

export const __openClawExtensionImportTestUtils = {
  createInstallSuccessPattern,
  isDirectoryLockError,
  isGatewayUnavailableError,
  isSupportedArchive,
  resolveExtractedPluginDirectory,
  runCommand,
  validateNativePluginDirectory,
};
