import { isGatewayRequestOutcomeUnknown } from '../../../shared/openclaw/gatewayRequestOutcome';
import {
  allowedPluginAction,
  blockedPluginAction,
  getExtensionProvidedManagement,
  PluginActionReason,
} from '../../../shared/plugins/management';
import type {
  ExtensionMcpMutationError,
  ExtensionMcpMutationResult,
  ExtensionMcpSettingsResult,
  ExtensionProvidedMcpServer,
} from '../../../shared/plugins/mcp';
import { PluginOperationStage } from '../../../shared/plugins/pluginOperation';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const withExtensionMcpManagement = (
  server: ExtensionProvidedMcpServer,
  userNames: ReadonlySet<string>,
  protectedIds: ReadonlySet<string>,
): ExtensionProvidedMcpServer => {
  const base = getExtensionProvidedManagement({
    id: server.providerId,
    name: server.providerName,
    scope: server.scope,
  });
  const toggle = protectedIds.has(server.providerId)
    ? blockedPluginAction(PluginActionReason.MANAGED_BY_SYSTEM)
    : server.toggleable === true && server.supported && !userNames.has(server.name)
      ? allowedPluginAction()
      : base.management.enable;
  return {
    ...server,
    ...base,
    management: { ...base.management, enable: toggle, disable: toggle },
  };
};

type Dependencies = {
  request: <T>(method: string, params?: unknown) => Promise<T>;
  listServers: () => Promise<ExtensionProvidedMcpServer[]>;
  readDefinition: (id: string) => Promise<Record<string, unknown> | null>;
};

const nativeErrorCode = (
  error: unknown,
  fallback: ExtensionMcpMutationError,
): ExtensionMcpMutationError => {
  const message = error instanceof Error ? error.message : '';
  if (/baseHash|conflict|changed since/i.test(message)) return 'conflict';
  if (/forbidden|unauthorized|permission|scope/i.test(message)) return 'forbidden';
  if (/invalid|validation|schema|unrecognized/i.test(message)) return 'invalid';
  if ((isRecord(error) && error.code === 'CLIENT_TIMEOUT') || /^(?:request timeout:|gateway request timed out)/i.test(message))
    return 'timed-out';
  if (isGatewayRequestOutcomeUnknown(error) || /disconnect|not connected|not running|unavailable|timeout|ENGINE_NOT_READY/i.test(message))
    return 'unavailable';
  return fallback;
};

/** Gateway configuration remains the sole authority, including scoped connection overrides. */
export class ExtensionMcpSettingsService {
  constructor(private readonly deps: Dependencies) {}

  private async snapshot() {
    const snapshot = await this.deps.request<{
      valid?: boolean;
      config?: unknown;
      sourceConfig?: unknown;
      hash?: string;
      configRevisionHash?: string;
      appliedConfigHash?: string;
    }>('config.get', {});
    if (
      snapshot.valid !== true ||
      !isRecord(snapshot.config) ||
      typeof snapshot.hash !== 'string' ||
      !snapshot.hash
    ) {
      throw new Error('Could not read native MCP configuration');
    }
    const config = isRecord(snapshot.sourceConfig) ? snapshot.sourceConfig : snapshot.config;
    const mcp = isRecord(config.mcp) ? config.mcp : {};
    const configured = isRecord(mcp.servers) ? mcp.servers : {};
    return {
      configured,
      revision: snapshot.hash,
      applied: typeof snapshot.configRevisionHash === 'string' &&
        snapshot.configRevisionHash.length > 0 &&
        snapshot.configRevisionHash === snapshot.appliedConfigHash,
    };
  }

  async readSettings(id: unknown): Promise<ExtensionMcpSettingsResult> {
    if (typeof id !== 'string' || !id.trim()) return { success: false, code: 'invalid' };
    try {
      const snapshot = await this.snapshot();
      const server = (await this.deps.listServers()).find(entry => entry.id === id);
      if (!server) return { success: false, code: 'forbidden' };
      const override = Object.hasOwn(snapshot.configured, server.name)
        ? snapshot.configured[server.name]
        : null;
      const hasConnection = isRecord(override) && ('command' in override || 'url' in override);
      const definition = hasConnection ? override : await this.deps.readDefinition(server.id);
      return {
        success: true,
        value: {
          server,
          revision: snapshot.revision,
          definition: definition
            ? { ...definition, ...(!hasConnection && isRecord(override) ? override : {}) }
            : null,
          override: isRecord(override) ? override : null,
        },
      };
    } catch (error) {
      return { success: false, code: nativeErrorCode(error, 'read-failed') };
    }
  }

  async setEnabled(
    input: unknown,
    onProgress?: (stage: PluginOperationStage) => void,
  ): Promise<ExtensionMcpMutationResult> {
    if (
      !isRecord(input) ||
      typeof input.id !== 'string' ||
      !input.id.trim() ||
      typeof input.enabled !== 'boolean' ||
      Object.keys(input).some(key => key !== 'id' && key !== 'enabled')
    ) {
      return { success: false, code: 'invalid' };
    }
    let failure: ExtensionMcpMutationError = 'read-failed';
    try {
      onProgress?.(PluginOperationStage.VALIDATING);
      const snapshot = await this.snapshot();
      const servers = await this.deps.listServers();
      const server = servers.find(entry => entry.id === input.id);
      const capability = input.enabled ? server?.management?.enable : server?.management?.disable;
      if (!server || !capability?.allowed || server.name === '__proto__') {
        return { success: false, code: 'forbidden' };
      }
      const configured = snapshot.configured;
      const current = Object.hasOwn(configured, server.name) ? configured[server.name] : undefined;
      if (current !== undefined && !isRecord(current)) {
        return { success: false, code: 'conflict' };
      }
      failure = 'apply-failed';
      if (server.enabled === input.enabled) {
        if (!snapshot.applied) return { success: false, code: failure };
        // Discovery is separate from config.get, which can still serve a cached
        // revision after an outside file edit. This checks the live source without writing.
        const receipt = await this.deps.request<{ ok?: boolean; noop?: boolean }>('config.patch', {
          baseHash: snapshot.revision, raw: '{}', response: 'summary',
        });
        return receipt?.ok === true && receipt.noop === true
          ? { success: true, extensionServers: servers }
          : { success: false, code: failure };
      }
      const onlyEnable = input.enabled && (!current || Object.keys(current).every(key => key === 'enabled'));
      const override = onlyEnable ? null : { enabled: input.enabled };
      onProgress?.(PluginOperationStage.SAVING_CONFIGURATION);
      // Native config.patch applies hot MCP changes before responding.
      const replyFailure = await this.deps
        .request<{ ok?: boolean }>('config.patch', {
          baseHash: snapshot.revision,
          raw: JSON.stringify({ mcp: { servers: { [server.name]: override } } }),
          response: 'summary',
        })
        .then(
          (saved): ExtensionMcpMutationError | undefined =>
            saved?.ok === true ? undefined : 'invalid-response',
          error => {
            if (!isGatewayRequestOutcomeUnknown(error)) throw error;
            return nativeErrorCode(error, 'unavailable');
          },
        );
      onProgress?.(PluginOperationStage.CONFIRMING);
      let code = replyFailure ?? failure;
      try {
        const applied = await this.snapshot();
        const appliedOverride = Object.hasOwn(applied.configured, server.name)
          ? applied.configured[server.name]
          : undefined;
        const matches = override === null
          ? appliedOverride === undefined
          : isRecord(appliedOverride) && appliedOverride.enabled === override.enabled;
        if (matches) {
          if (!applied.applied) {
            return { success: false, code: 'saved-not-applied', mutationCompleted: true };
          }
          const confirmed = await this.deps.listServers();
          if (confirmed.find(entry => entry.id === input.id)?.enabled === input.enabled) {
            return { success: true, extensionServers: confirmed };
          }
        }
      } catch {
        code = replyFailure ?? 'read-failed';
      }
      return {
        success: false,
        code,
        ...(replyFailure ? { operationUnconfirmed: true as const } : { mutationCompleted: true as const }),
      };
    } catch (error) {
      return { success: false, code: nativeErrorCode(error, failure) };
    }
  }
}
