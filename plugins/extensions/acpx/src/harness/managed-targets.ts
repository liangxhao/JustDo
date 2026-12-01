import type { PrepareNativeAcpPolicy } from './native-acp-launch.js';

export interface HarnessMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

/** Effective native launch identity. No credential or run receipt is stored here. */
export interface ManagedHarnessPolicy {
  readonly target: string;
  readonly cliVersion: string;
  readonly adapterVersion: string;
  readonly policyVersion: number;
  readonly modelId?: string;
}

export interface ManagedAcpLaunchInput {
  target: string;
  command: string[];
  pluginRoot: string;
  wrapperRoot: string;
  cwd: string;
  env: Record<string, string>;
  modelId?: string;
  scopeKey?: string;
}

export interface ManagedAcpLaunch {
  command: string[];
  env: Record<string, string>;
  policy: ManagedHarnessPolicy;
  privateCwd?: string;
  elicitationModes?: [];
  retire?: () => Promise<void>;
}

interface ManagedAgentDefinition {
  label: string;
  prepareLaunch(input: ManagedAcpLaunchInput): Promise<ManagedAcpLaunch>;
  policyWrapper?: { fileName: string; marker: string };
  catalogModelIds?: readonly string[];
  fixedModel?: true;
  persistUnsettledInput?: true;
  discussion?: {
    policyVersion: number;
    defaultModelId?: string;
    modelIds(policy: ManagedHarnessPolicy): readonly string[];
  };
}

function nativeLaunch(preparePolicy: PrepareNativeAcpPolicy): ManagedAgentDefinition['prepareLaunch'] {
  return async input =>
    (await import('./native-acp-launch.js')).prepareNativeAcpHarnessLaunch(input, preparePolicy);
}

const fixedNativeDiscussion: NonNullable<ManagedAgentDefinition['discussion']> = {
  policyVersion: 1,
  modelIds: policy => policy.adapterVersion === 'native-acp' && policy.modelId ? [policy.modelId] : [],
};

const codexDiscussionVersions = new Set([
  'codex-cli 0.166.0-alpha.6',
  'codex-cli 0.167.0-alpha.3.2',
  'codex-cli 0.167.0-alpha.4.1',
]);

/** Static target declarations. Launch policies load only when the target is prepared. */
const targets = {
  claude: {
    label: 'Claude Code',
    policyWrapper: {
      fileName: 'claude-agent-acp-wrapper.mjs',
      marker: 'agent-runtime-claude-policy-v1',
    },
    prepareLaunch: async input => (await import('./claude-launch.js')).prepareManagedClaudeLaunch(input),
    discussion: {
      policyVersion: 1,
      defaultModelId: 'sonnet',
      modelIds: policy => policy.adapterVersion === '0.85.1' && policy.cliVersion === '2.1.259 (Claude Code)'
        ? ['sonnet']
        : [],
    },
  },
  codex: {
    label: 'Codex',
    policyWrapper: {
      fileName: 'codex-acp-wrapper.mjs',
      marker: 'agent-runtime-codex-policy-v1',
    },
    catalogModelIds: ['gpt-5.4'],
    prepareLaunch: async input => (await import('./codex-launch.js')).prepareManagedCodexLaunch(input),
    discussion: {
      policyVersion: 1,
      defaultModelId: 'gpt-5.4',
      modelIds: policy => policy.adapterVersion === '2.1.1' && codexDiscussionVersions.has(policy.cliVersion)
        ? ['gpt-5.4']
        : [],
    },
  },
  opencode: {
    label: 'OpenCode',
    fixedModel: true,
    prepareLaunch: async input => (await import('./opencode-launch.js')).prepareManagedOpenCodeLaunch(input),
    discussion: fixedNativeDiscussion,
  },
  'deepseek-harness': {
    label: 'DeepSeek Harness',
    fixedModel: true,
    persistUnsettledInput: true,
    prepareLaunch: nativeLaunch(async input =>
      (await import('./deepseek-launch.js')).prepareDeepSeekHarnessLaunch(input)),
    discussion: fixedNativeDiscussion,
  },
  hermes: {
    label: 'Hermes',
    fixedModel: true,
    prepareLaunch: nativeLaunch(async input =>
      (await import('./hermes-launch.js')).prepareHermesHarnessLaunch(input)),
    discussion: fixedNativeDiscussion,
  },
} satisfies Record<string, ManagedAgentDefinition>;

export type ManagedAcpTarget = keyof typeof targets;
export const MANAGED_AGENT_DEFINITIONS: Readonly<Record<ManagedAcpTarget, ManagedAgentDefinition>> = targets;
export const MANAGED_ACP_TARGETS: readonly ManagedAcpTarget[] = Object.keys(targets) as ManagedAcpTarget[];

export function verifiedDiscussionModels(
  target: ManagedAcpTarget,
  policy: ManagedHarnessPolicy | undefined,
): readonly string[] {
  const discussion = MANAGED_AGENT_DEFINITIONS[target].discussion;
  if (!discussion || policy?.target !== target || policy.policyVersion !== discussion.policyVersion) return [];
  return discussion.modelIds(policy);
}
