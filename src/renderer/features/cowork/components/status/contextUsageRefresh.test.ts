import { describe, expect, it } from 'vitest';

import {
  contextUsageMatchesSession,
  resolveContextUsageDisplay,
  resolveContextUsageLimit,
} from './contextUsageRefresh';

describe('resolveContextUsageLimit', () => {
  it('uses the effective prompt budget ahead of the model context window', () => {
    const limit = resolveContextUsageLimit({ contextTokens: 200_000, promptBudgetBeforeReserve: 100_000 }, 300_000);
    expect(resolveContextUsageDisplay(80_000, limit).percentage).toBe(80);
  });

  it('uses the Gateway context window when available', () => {
    const limit = resolveContextUsageLimit({ contextTokens: 200_000 }, 300_000);
    expect(limit).toBe(200_000);
    expect(resolveContextUsageDisplay(80_000, limit).percentage).toBe(40);
  });

  it('falls back to the configured model window when Gateway has no valid window', () => {
    expect(resolveContextUsageLimit({ contextTokens: null }, 300_000)).toBe(300_000);
    expect(resolveContextUsageLimit({ contextTokens: 0, promptBudgetBeforeReserve: Infinity })).toBe(0);
  });
});

describe('resolveContextUsageDisplay', () => {
  it('keeps displayed usage within the configured context window', () => {
    expect(resolveContextUsageDisplay(250_000, 200_000)).toEqual({
      usedTokens: 200_000,
      percentage: 100,
      overflowed: true,
    });
  });

  it('normalizes invalid negative values', () => {
    expect(resolveContextUsageDisplay(-10, 200_000)).toEqual({
      usedTokens: 0,
      percentage: 0,
      overflowed: false,
    });
  });

  it('accepts compact and agent-qualified aliases for the same managed session', () => {
    expect(contextUsageMatchesSession('justdo:session-1', 'agent:main:justdo:session-1')).toBe(true);
    expect(contextUsageMatchesSession('agent:main:justdo:session-1', 'agent:main:justdo:session-1')).toBe(true);
    expect(contextUsageMatchesSession('justdo:session-2', 'agent:main:justdo:session-1')).toBe(false);
    expect(contextUsageMatchesSession('agent:other:justdo:session-1', 'agent:main:justdo:session-1')).toBe(false);
  });

  it('accepts the authoritative key of a session opened through another entry point', () => {
    expect(contextUsageMatchesSession('agent:main:imported-session', 'agent:main:imported-session')).toBe(true);
  });
});
