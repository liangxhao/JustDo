const NATIVE_ACP_TARGETS = ['opencode', 'deepseek-harness', 'hermes'] as const;
export type NativeAcpTarget = (typeof NATIVE_ACP_TARGETS)[number];
export type ManagedAcpTarget = 'claude' | 'codex' | NativeAcpTarget;

export function isNativeAcpTarget(target: ManagedAcpTarget): target is NativeAcpTarget {
  return NATIVE_ACP_TARGETS.some(value => value === target);
}

/** Enforced native policy identity; never a credential or a model execution receipt. */
export type ManagedHarnessPolicy = {
  readonly cliVersion: string;
  readonly adapterVersion: string;
  readonly policyVersion: number;
} & ({ readonly target: 'claude' | 'codex'; readonly modelId?: never } | {
  readonly target: NativeAcpTarget;
  /** The only route configured by the versioned native ACP launch policy. */
  readonly modelId: string;
});

/** Each model/version tuple needs independent group context and lifecycle proof. */
export function verifiedDiscussionModels(policy: ManagedHarnessPolicy | undefined): readonly string[] {
  if (policy?.policyVersion !== 1) return [];
  if (policy.target === 'claude' && policy.adapterVersion === '0.85.1' &&
      policy.cliVersion === '2.1.259 (Claude Code)') return ['sonnet'];
  if (policy.target === 'codex' && policy.adapterVersion === '2.1.1' &&
      (policy.cliVersion === 'codex-cli 0.166.0-alpha.6' ||
       policy.cliVersion === 'codex-cli 0.167.0-alpha.3.2' ||
       policy.cliVersion === 'codex-cli 0.167.0-alpha.4.1')) return ['gpt-5.4'];
  if (isNativeAcpTarget(policy.target) && policy.adapterVersion === 'native-acp' && policy.modelId)
    return [policy.modelId];
  return [];
}
