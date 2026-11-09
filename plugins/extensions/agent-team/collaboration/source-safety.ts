import { createHash } from 'node:crypto';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { getSessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import { parseCollaborationSourceSafety, type CollaborationSourceSafety } from '../contracts/collaborationSourceSafety';

const builtin = (id: unknown) => id === undefined || id === '' || ['openclaw', 'auto', 'default'].includes(String(id));
const empty = (value: unknown) => value === undefined ||
  (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
// Diagnostics contain field digests only and never participate in admission.
const diagnosticFacts = new Map<string, Record<string, string>>();

/** Independent collaboration currently supports only the common full local source ceiling. */
export function assertSimpleCollaborationSourceSafety(api: OpenClawPluginApi, sessionKey: string,
  expected?: CollaborationSourceSafety): CollaborationSourceSafety {
  let changedFields: string[] = [];
  const unsupported = (): never => {
    if (expected) api.logger.warn(`[AgentTeam] source safety changed fields=${changedFields.join(',') || 'unavailable'}`);
    throw new Error('teamCollaborationSourcePolicyUnsupported');
  };
  if (!/^agent:[^:]+:justdo:[^:]+$/u.test(sessionKey)) return unsupported();
  const agentId = sessionKey.split(':')[1];
  const cfg = api.runtime.config.current();
  const agent = cfg.agents?.entries?.[agentId];
  const entry = getSessionEntry({ sessionKey, agentId, readConsistency: 'latest' });
  const sourceTools = agent?.tools;
  const sourceSandbox = agent?.sandbox;
  const fields = { sessionKey, sessionId: entry?.sessionId, lifecycleRevision: entry?.lifecycleRevision,
    archivedAt: entry?.archivedAt, sessionRoot: entry?.sessionRoot, permissionMode: entry?.permissionMode,
    agentRuntimeOverride: entry?.agentRuntimeOverride, agentHarnessId: entry?.agentHarnessId, acp: entry?.acp,
    providerOverride: entry?.providerOverride, modelOverride: entry?.modelOverride, authProfileOverride: entry?.authProfileOverride,
    toolOverrides: entry?.toolOverrides, inheritedToolPolicyVersion: entry?.inheritedToolPolicyVersion,
    inheritedToolPolicySource: entry?.inheritedToolPolicySource, inheritedToolAllow: entry?.inheritedToolAllow,
    inheritedToolDeny: entry?.inheritedToolDeny, execHost: entry?.execHost, execNode: entry?.execNode, execCwd: entry?.execCwd,
    elevatedLevel: entry?.elevatedLevel, sandboxMode: entry?.sandboxMode, sandbox: entry?.sandbox,
    nativeRuntimeConsent: entry?.nativeRuntimeConsent, agentTools: agent?.tools, agentSandbox: agent?.sandbox,
    agentModelPolicy: agent?.modelPolicy, agentRuntime: agent?.runtime, agentModels: agent?.models,
    defaultSandbox: cfg.agents?.defaults?.sandbox, globalTools: cfg.tools };
  const facts = Object.fromEntries(Object.entries(fields).map(([name, value]) =>
    [name, createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex')]));
  if (expected) {
    const previous = diagnosticFacts.get(expected.policyFingerprint);
    if (previous) changedFields = Object.keys(facts).filter(name => facts[name] !== previous[name]);
  }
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
  if (diagnosticFacts.size >= 256) diagnosticFacts.delete(diagnosticFacts.keys().next().value!);
  diagnosticFacts.set(receipt.policyFingerprint, facts);
  return receipt;
}
