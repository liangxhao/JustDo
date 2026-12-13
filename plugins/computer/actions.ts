export const computerKeys = [
  'Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
] as const;
export type ComputerKey = typeof computerKeys[number];

export type ComputerAction =
  | { action: 'screenshot' }
  | { action: 'click' | 'double_click' | 'right_click' | 'move'; x: number; y: number }
  | { action: 'scroll'; x: number; y: number; direction: 'up' | 'down'; steps?: number }
  | { action: 'type'; text: string }
  | { action: 'press'; key: ComputerKey };

export const maxComputerDimension = 1600;

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function parseComputerAction(value: unknown): ComputerAction {
  const invalid = () => new Error('Invalid computer action.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { action, x, y, key, text, direction, steps = 3 } = value as Record<string, unknown>;
  const only = (...names: string[]) => Object.keys(value).every(name => name === 'action' || names.includes(name));
  switch (action) {
    case 'screenshot':
      if (only()) return { action };
      break;
    case 'press':
      if (only('key') && computerKeys.some(candidate => candidate === key)) return { action, key: key as ComputerKey };
      break;
    case 'type':
      if (only('text') && typeof text === 'string' && text.length >= 1 && text.length <= 500 &&
          !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text)) return { action, text };
      break;
    case 'scroll':
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'move':
      if (!integer(x, 0, maxComputerDimension - 1) || !integer(y, 0, maxComputerDimension - 1)) break;
      if (action === 'scroll') {
        if (only('x', 'y', 'direction', 'steps') && (direction === 'up' || direction === 'down') &&
            integer(steps, 1, 10)) return { action, x, y, direction, steps };
      } else if (only('x', 'y')) return { action, x, y };
  }
  throw invalid();
}
