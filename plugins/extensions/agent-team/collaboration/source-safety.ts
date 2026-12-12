import { createHash } from 'node:crypto';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { getSessionEntryAsync } from 'openclaw/plugin-sdk/session-store-runtime';

import { type CollaborationSourceSafety,parseCollaborationSourceSafety } from '../contracts/collaborationSourceSafety';

const builtin = (id: unknown) => id === undefined || id === '' || ['openclaw', 'auto', 'default'].includes(String(id));
const empty = (value: unknown) => value === undefined ||
  (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
/** Independent collaboration currently supports only the common full local source ceiling. */
export async function assertSimpleCollaborationSourceSafety(api: OpenClawPluginApi, sessionKey: string,
  expected?: CollaborationSourceSafety): Promise<CollaborationSourceSafety> {
  const unsupported = (): never => {
    if (expected) api.logger.warn('[AgentTeam] Could not confirm the original collaboration source policy.');
    throw new Error('teamCollaborationSourcePolicyUnsupported');
  };
  if (!/^agent:[^:]+:justdo:[^:]+$/u.test(sessionKey)) return unsupported();
  const agentId = sessionKey.split(':')[1];
  const entry = await getSessionEntryAsync({ sessionKey, agentId, readConsistency: 'latest' });
  const cfg = api.runtime.config.current();
  const agent = cfg.agents?.entries?.[agentId];
  const sourceTools = agent?.tools;
  const sourceSandbox = agent?.sandbox;
  if (!agent || !entry?.sessionId || entry.archivedAt !== undefined || entry.permissionMode !== 'full' ||
      !(entry.lifecycleRevision === null || (typeof entry.lifecycleRevision === 'string' && entry.lifecycleRevision)) ||
      entry.acp || agent.runtime?.type === 'acp' || !builtin(entry.agentRuntimeOverride) || !builtin(entry.agentHarnessId) ||
      (entry.agentRuntimeOverride !== 'openclaw' &&
        Object.values({ ...cfg.agents?.defaults?.models, ...agent.models }).some(model => !builtin(model.agentRuntime?.id))) ||
      !empty(entry.toolOverrides) || entry.inheritedToolPolicyVersion !== undefined || entry.inheritedToolPolicySource !== undefined ||
      entry.inheritedToolAllow !== undefined || entry.inheritedToolDeny !== undefined ||
      entry.execHost !== undefined || entry.execNode !== undefined || entry.execCwd !== undefined ||
      (entry.elevatedLevel !== undefined && entry.elevatedLevel !== 'off') ||
      (entry.sandboxMode !== undefined && entry.sandboxMode !== 'off') ||
      entry.sandbox !== undefined || entry.nativeRuntimeConsent !== undefined || !empty(agent.modelPolicy) ||
      (sourceTools && Object.keys(sourceTools).some(key => key !== 'profile')) ||
      (sourceTools?.profile !== undefined && sourceTools.profile !== 'full') ||
      (sourceSandbox && (Object.keys(sourceSandbox).some(key => key !== 'mode') ||
        (sourceSandbox.mode !== undefined && sourceSandbox.mode !== 'off'))) ||
      (cfg.tools?.profile !== undefined && cfg.tools.profile !== 'full') || !empty(cfg.tools?.byProvider) ||
      (cfg.agents?.defaults?.sandbox?.mode !== undefined && cfg.agents.defaults.sandbox.mode !== 'off'))
    return unsupported();
  const policy = [entry.sessionRoot, entry.permissionMode, entry.agentRuntimeOverride,
    // Native finalization materializes undefined -> openclaw for this historical
    // display field. The guard above still rejects every external value.
    'openclaw', entry.providerOverride, entry.modelOverride, entry.authProfileOverride,
    entry.toolOverrides, entry.inheritedToolPolicyVersion, entry.inheritedToolPolicySource,
    entry.inheritedToolAllow, entry.inheritedToolDeny, entry.execHost, entry.execNode, entry.execCwd,
    entry.elevatedLevel, entry.sandboxMode, entry.sandbox, entry.nativeRuntimeConsent, agent.tools, agent.sandbox,
    agent.modelPolicy, agent.runtime, agent.models, cfg.agents?.defaults?.sandbox, cfg.tools];
  const receipt = parseCollaborationSourceSafety({ sessionKey, sessionId: entry.sessionId,
    lifecycleRevision: entry.lifecycleRevision, policyFingerprint: createHash('sha256').update(JSON.stringify(policy)).digest('hex') });
  if (expected && JSON.stringify(receipt) !== JSON.stringify(parseCollaborationSourceSafety(expected))) return unsupported();
  return receipt;
}
