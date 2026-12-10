import { describe, expect, test } from 'vitest';

import { isEntryAfterLatestReset } from './transcript-identity';

describe('native transcript reset boundary', () => {
  test('only allows actions on entries after the latest reset', () => {
    const messages = [
      { role: 'user', __openclaw: { id: 'retired-user' } },
      { role: 'system', __openclaw: { id: 'older-reset', kind: 'reset' } },
      { role: 'user', __openclaw: { id: 'second-retired-user' } },
      { role: 'system', __openclaw: { id: 'latest-reset', kind: 'reset' } },
      { role: 'user', __openclaw: { id: 'active-user' } },
    ];

    expect(isEntryAfterLatestReset(messages, 'retired-user')).toBe(false);
    expect(isEntryAfterLatestReset(messages, 'second-retired-user')).toBe(false);
    expect(isEntryAfterLatestReset(messages, 'latest-reset')).toBe(false);
    expect(isEntryAfterLatestReset(messages, 'active-user')).toBe(true);
    expect(isEntryAfterLatestReset(messages.slice(0, 1), 'retired-user')).toBe(true);
  });

  test('uses the native reset marker inside a wrapped history entry', () => {
    const messages = [
      { role: 'user', __openclaw: { id: 'retired-user' } },
      {
        __openclaw: { id: 'envelope' },
        message: { role: 'system', __openclaw: { id: 'reset', kind: 'reset' } },
      },
      { role: 'assistant', __openclaw: { id: 'active-answer' } },
    ];

    expect(isEntryAfterLatestReset(messages, 'retired-user')).toBe(false);
    expect(isEntryAfterLatestReset(messages, 'active-answer')).toBe(true);
  });
});
