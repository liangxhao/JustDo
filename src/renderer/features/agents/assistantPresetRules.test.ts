import { afterEach, expect, it, vi } from 'vitest';

const template = vi.hoisted(() => ({ value: '' }));
vi.mock('../../../../resources/openclaw/docs/reference/templates/AGENTS.md?raw', () => ({
  get default() { return template.value; },
}));

afterEach(() => vi.resetModules());

it.each([
  { name: 'LF', newline: '\n' },
  { name: 'CRLF', newline: '\r\n' },
  { name: 'CR', newline: '\r' },
])('keeps the role editor baseline identical across $name template checkouts', async ({ newline }) => {
  template.value = ['', '# Baseline', '', 'Keep existing work.', 'Finish.', ''].join(newline);

  const { getAssistantPresetRules } = await import('./assistantPresetRules');

  expect(getAssistantPresetRules('Research')).toMatch(
    /^# Baseline\n\nKeep existing work\.\nFinish\.\n\n## 你的专长：调研分析\n/,
  );
});
