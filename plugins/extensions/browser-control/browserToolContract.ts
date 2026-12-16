export const browserToolName = 'browser';
export const browserFileActions = ['pdf', 'download', 'waitfordownload', 'upload'] as const;
const browserEmbeddedActions = [...browserFileActions, 'openFile', 'dialog', 'emulate', 'profiles', 'table'] as const;
const browserEmbeddedActs = ['frameClick', 'frameFill', 'evaluate'] as const;
export const browserScriptData = ['text', 'table', 'accessibility'] as const;
export const browserScriptSourceLimit = 4000;

export function isBrowserScriptSource(value: unknown): value is string {
  return typeof value === 'string' && value.length <= browserScriptSourceLimit && !!value.trim() &&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value.replaceAll(/[\t\n\r]/g, ''));
}

export function isBrowserEmbeddedAction(action: unknown) {
  return browserEmbeddedActions.some(candidate => candidate === action) || browserEmbeddedActs.some(candidate => candidate === action);
}

export function isBrowserFileAction(action: unknown): action is typeof browserFileActions[number] {
  return browserFileActions.some(candidate => candidate === action);
}
export const browserActions = [
  'doctor', 'status', 'start', 'stop', 'tabs', 'open', 'launch', 'focus', 'close', 'snapshot', 'text', 'screenshot',
  'navigate', 'console', 'requests', 'errors', ...browserEmbeddedActions, 'act',
] as const;
export const browserTargets = ['embedded', 'chrome'] as const;
export const browserKeys = ['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'] as const;
export const browserDirections = ['up', 'down'] as const;
export const browserBatchLimit = 20;
export const browserBatchActions = [
  'click', 'clickCoords', 'close', 'drag', 'fill', 'hover', 'press', 'resize', 'scroll', 'scrollIntoView', 'select', 'type', 'wait',
] as const;
export const browserPointerButtons = ['left', 'right', 'middle'] as const;
export const browserPointerModifiers = ['alt', 'control', 'meta', 'shift'] as const;

export type BrowserConnection = 'extension' | 'cdp';
export type BrowserToolResult = string | {
  text: string;
  image?: { mimeType: 'image/png' | 'image/jpeg'; data: string };
};
type Observation = {
  action: 'snapshot' | 'text';
  query?: string;
  selector?: string;
  maxChars?: number;
  frame?: string;
  frameOrigin?: string;
  interactive?: boolean;
  urls?: boolean;
  limit?: number;
  ref?: string;
};
type Click = { action: 'click'; ref?: string; text?: string; selector?: string };
type Fill = { action: 'fill' | 'type'; ref: string; text: string; submit?: boolean };
export type BrowserFormField = { ref: string } & (
  | { type: 'text'; value: string }
  | { type: 'checkbox' | 'radio'; value: boolean }
  | { type: 'select'; value: string | string[] }
);
export const browserLoadStates = ['domcontentloaded', 'load', 'networkidle'] as const;
export const browserSelectorStates = ['enabled', 'disabled', 'checked', 'unchecked'] as const;
type Wait = {
  action: 'wait';
  selectorState?: typeof browserSelectorStates[number];
  text?: string;
  textGone?: string;
  selector?: string;
  url?: string;
  loadState?: typeof browserLoadStates[number];
  timeMs?: number;
  timeoutMs?: number;
};

export type BrowserPageRequest = (
  | Observation
  | { action: 'table'; selector?: string; frame?: string; limit?: number; maxChars?: number }
  | { action: 'navigate'; url: string }
  | Click
  | { action: 'clickCoords'; x: number; y: number; doubleClick?: boolean; delayMs?: number;
      button?: typeof browserPointerButtons[number]; modifiers?: (typeof browserPointerModifiers[number])[] }
  | Fill
  | { action: 'fill'; fields: BrowserFormField[] }
  | Wait
  | { action: 'scroll'; direction: typeof browserDirections[number] }
  | { action: 'press'; ref?: string; key: string }
  | { action: 'scrollIntoView' | 'hover'; ref: string }
  | { action: 'drag'; startRef: string; endRef: string }
  | ({ action: 'select'; ref: string } & ({ option: string } | { values: string[] }))
) & { targetId?: string };
export type BrowserFileRequest = (
  | { action: 'pdf'; path?: string }
  | { action: 'download'; path: string; url?: string; ref?: string; timeoutMs?: number }
  | { action: 'waitfordownload'; path?: string; timeoutMs?: number }
  | { action: 'upload'; paths: string[]; element?: string; inputRef?: string; ref?: string; frame?: string }
) & { targetId?: string };

export type BrowserBatchAction = Extract<BrowserPageRequest, { action: typeof browserBatchActions[number] }> |
  ({ action: 'resize'; width: number; height: number } | { action: 'close' }) & { targetId?: string };

export type BrowserBatchRequest = { action: 'batch'; actions: BrowserBatchAction[]; targetId?: string };

export type BrowserFrameAction = { frame: string; frameOrigin: string; targetId?: string } &
  ({ selector: string; label?: never } | { label: string; selector?: never }) &
  ({ action: 'frameClick' } | { action: 'frameFill'; text: string });

export type BrowserScriptRequest = {
  action: 'evaluate'; fn: string; data: typeof browserScriptData[number]; targetId?: string;
  selector?: string; frame?: string; ref?: string;
};

export type BrowserRequest = BrowserPageRequest | BrowserFileRequest | BrowserBatchRequest | BrowserFrameAction | BrowserScriptRequest | ((
  | { action: 'open'; url: string }
  | { action: 'openFile'; path: string }
  | { action: 'start' | 'stop' | 'tabs' | 'focus' | 'close' }
  | { action: 'dialog'; dialogId?: string; accept: boolean; promptText?: string; timeoutMs?: number }
  | { action: 'resize'; width: number; height: number }
  | { action: 'emulate'; device?: string; colorScheme?: 'light' | 'dark' | 'none'; timezoneId?: string; locale?: string }
  | { action: 'screenshot'; type?: 'png' | 'jpeg'; deliver?: boolean; fullPage?: boolean }
  | { action: 'console' | 'requests' | 'errors'; limit?: number }
) & { targetId?: string });

export type BrowserCommand = (
  | { action: 'doctor' | 'status' | 'profiles' }
  | { action: 'launch'; url?: string }
  | BrowserRequest
) & { browser?: typeof browserTargets[number]; headless?: boolean; profile?: string };

export function describeBrowserCapabilities(
  browser: typeof browserTargets[number],
  connection?: BrowserConnection,
  viewportScreenshot = false,
) {
  const pageActions = ['tabs', 'open', 'navigate', 'text', 'snapshot', 'act'];
  if (browser === 'chrome' && !connection) {
    return {
      actions: ['doctor', 'status', 'launch'],
      act: [],
      notes: ['Connect Chrome and authorize a tab or test Chrome Remote Debugging in Settings.'],
    };
  }
  const actions = ['doctor', 'status', ...pageActions];
  if (viewportScreenshot || connection === 'cdp') actions.push('screenshot');
  if (browser === 'chrome') {
    actions.push('launch');
    if (connection === 'extension') actions.push('focus');
  }
  else actions.push('start', 'stop', 'focus', 'close', 'console', 'requests', 'errors', ...browserEmbeddedActions);

  return {
    actions,
    act: connection === 'cdp'
      ? ['click', 'type', 'fill', 'press', 'hover', 'drag', 'scroll', 'wait']
      : ['click', 'type', 'select', 'fill', 'press', 'scrollIntoView', 'wait', 'scroll',
        ...(browser === 'embedded' ? ['batch', 'hover', 'clickCoords', 'drag', 'resize', 'close', ...browserEmbeddedActs] : [])],
    notes: connection === 'cdp'
      ? ['Use the targetId of a tab opened in this task and take a fresh accessibility snapshot before acting.',
        'Use scroll up or down to move one page. Fill accepts a single control reference and text.']
      : [
        'Use the latest visible snapshot and a current control reference. Query before truncation on a long page.',
        'Use PageDown or PageUp to scroll, and check the page after a click or uncertain action.',
        ...(browser === 'embedded' ? [
          'Set fullPage=true on screenshot only when the entire page is needed.',
          'Use table for structured visible table rows, or text with a current ref for one control’s visible text.',
          'Use act.evaluate fn=data=>... to compute a JSON result offline from an approved text, table or accessibility dataset.',
          'A parent snapshot can list crossOriginFrames with selector and originHint. Use snapshot with frame and matching frameOrigin for accessibility labels. Use a single frameClick or frameFill with that scope and an exact control label or selector.',
        ] : []),
      ],
  };
}
