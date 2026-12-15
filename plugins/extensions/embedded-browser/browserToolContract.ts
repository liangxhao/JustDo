export const browserKeys = ['Enter', 'Escape', 'ArrowUp', 'ArrowDown'] as const;
export const browserDirections = ['up', 'down'] as const;

export type BrowserRequest =
  | { action: 'snapshot' }
  | { action: 'navigate'; url: string }
  | { action: 'click'; ref: string }
  | { action: 'fill'; ref: string; text: string }
  | { action: 'scroll'; direction: typeof browserDirections[number] }
  | { action: 'press'; ref: string; key: typeof browserKeys[number] }
  | { action: 'select'; ref: string; option: string };
