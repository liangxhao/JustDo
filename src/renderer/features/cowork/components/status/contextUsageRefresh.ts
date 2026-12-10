import { normalizeMessageSessionKey } from '@shared/openclaw/messageDomain';

export const resolveContextUsageLimit = (
  usage: { contextTokens: number | null; promptBudgetBeforeReserve?: number },
  fallback?: number,
) => {
  const validLimit = (value: number | null | undefined): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (validLimit(usage.promptBudgetBeforeReserve)) return usage.promptBudgetBeforeReserve;
  if (validLimit(usage.contextTokens)) return usage.contextTokens;
  return validLimit(fallback) ? fallback : 0;
};

export const resolveContextUsageDisplay = (totalTokens: number, contextTokens: number) => {
  const normalizedContextTokens = Number.isFinite(contextTokens) ? Math.max(0, contextTokens) : 0;
  const normalizedTotalTokens = Number.isFinite(totalTokens) ? Math.max(0, totalTokens) : 0;
  const usedTokens =
    normalizedContextTokens > 0
      ? Math.min(normalizedTotalTokens, normalizedContextTokens)
      : normalizedTotalTokens;
  const percentage =
    normalizedContextTokens > 0
      ? Math.min(100, Math.round((usedTokens / normalizedContextTokens) * 100))
      : 0;
  return {
    usedTokens,
    percentage,
    overflowed: normalizedContextTokens > 0 && normalizedTotalTokens > normalizedContextTokens,
  };
};

export const contextUsageMatchesSession = (
  usageSessionKey: string,
  sessionKey: string,
): boolean => {
  const usage = usageSessionKey.trim().toLowerCase();
  const expected = sessionKey.trim().toLowerCase();
  if (usage === expected) return true;
  // Managed shorthand is an alias. Two different fully qualified owners are not.
  return (usage.startsWith('justdo:') || expected.startsWith('justdo:')) &&
    normalizeMessageSessionKey(usage) === normalizeMessageSessionKey(expected);
};
