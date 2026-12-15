import {
  parseElementDetails, parseInteraction, RecordingDetailLimits, type RecordingElementDetails, type RecordingInteraction,
} from './recording-details.js';
import { sanitizeRecordingLocation, sanitizeRecordingText } from './recording-privacy.js';

export const BrowserRecordingGuestChannel = {
  Control: 'browser-recording:control',
  Event: 'browser-recording:event',
  Ready: 'browser-recording:ready',
  Capture: 'browser-recording:capture',
} as const;

export type BrowserRecordingGuestControl = { epoch: number; active: boolean };
export type BrowserRecordingGuestReady = BrowserRecordingGuestControl & { documentId: string };
export const RecordingAction = {
  Click: 'click',
  DoubleClick: 'doubleClick',
  Input: 'input',
  Select: 'select',
  Key: 'key',
  Scroll: 'scroll',
  Navigate: 'navigate',
  SwitchTab: 'switchTab',
  OpenTab: 'openTab',
  CloseTab: 'closeTab',
  Gap: 'gap',
  ContextMenu: 'contextMenu',
  Drag: 'drag',
  Hover: 'hover',
  Observe: 'observe',
} as const;
export type RecordingActionType = (typeof RecordingAction)[keyof typeof RecordingAction];
export type BrowserRecordingTarget = RecordingElementDetails & {
  frameUrl?: string;
  tag: string;
  role: string;
  name: string;
  selector: string;
  /** Bounded, shallow HTML description, never a live DOM subtree. */
  html?: string;
};
export type BrowserRecordingGuestEvent = {
  relatedSequence?: number;
  url?: string;
  title?: string;
  time?: number;
  occurredAt?: number;
  firstInputAt?: number;
  epoch: number;
  documentId: string;
  sequence: number;
  action: RecordingActionType;
  target?: BrowserRecordingTarget;
  value?: string;
  interaction?: RecordingInteraction;
  sensitive?: boolean;
};
export const recordingText = (value: unknown, max = 160): string =>
  sanitizeRecordingText(value, max);
/** Chromium may use the URL as a temporary title during redirects. */
export function recordingPageTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (/^https?:\/\//i.test(text)) return recordingText(recordingUrl(text));
  if (/^[a-z\d.-]+\.[a-z]{2,}(?:\/|\?)/i.test(text)) {
    return recordingText(recordingUrl(`https://${text}`).replace(/^https:\/\//, ''));
  }
  return recordingText(text);
}
export function recordingUrl(value: string): string {
  return sanitizeRecordingLocation(value);
}
const guestActions = new Set<string>([
  RecordingAction.Click,
  RecordingAction.DoubleClick,
  RecordingAction.Input,
  RecordingAction.Select,
  RecordingAction.Key,
  RecordingAction.Scroll,
  RecordingAction.ContextMenu,
  RecordingAction.Drag,
  RecordingAction.Hover,
  RecordingAction.Observe,
]);
export function parseRecordingGuestEvent(value: unknown): BrowserRecordingGuestEvent | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.epoch !== 'number' ||
    !Number.isSafeInteger(v.epoch) ||
    v.epoch < 1 ||
    typeof v.documentId !== 'string' ||
    !/^[a-f0-9]{32}$/.test(v.documentId) ||
    !Number.isSafeInteger(v.sequence) ||
    (v.sequence as number) < 1 ||
    typeof v.action !== 'string' ||
    !guestActions.has(v.action)
  )
    return null;
  const rawTarget =
    v.target && typeof v.target === 'object' ? (v.target as Record<string, unknown>) : null;
  const t =
    v.sensitive === true && rawTarget
      ? ({ tag: rawTarget.tag, role: '', name: '', selector: '' } as Record<string, unknown>)
      : rawTarget;
  return {
    epoch: v.epoch,
    documentId: v.documentId,
    sequence: v.sequence as number,
    ...(Number.isSafeInteger(v.relatedSequence) && Number(v.relatedSequence) > 0
      ? { relatedSequence: Number(v.relatedSequence) }
      : {}),
    action: v.action as RecordingActionType,
    ...(typeof v.url === 'string' ? { url: recordingUrl(v.url) } : {}),
    ...(typeof v.title === 'string' ? { title: recordingPageTitle(v.title) } : {}),
    ...(typeof v.time === 'number' && Number.isFinite(v.time) ? { time: v.time } : {}),
    ...(typeof v.occurredAt === 'number' && Number.isFinite(v.occurredAt)
      ? { occurredAt: v.occurredAt }
      : {}),
    ...(typeof v.firstInputAt === 'number' && Number.isFinite(v.firstInputAt)
      ? { firstInputAt: v.firstInputAt }
      : {}),
    ...(t
      ? {
          target: {
            ...parseElementDetails(t),
            tag: recordingText(t.tag, 40),
            role: recordingText(t.role, 40),
            name: recordingText(t.name),
            selector:
              typeof t.selector === 'string' && t.selector.length <= RecordingDetailLimits.selector &&
                recordingText(t.selector, RecordingDetailLimits.selector) === t.selector
                ? t.selector
                : '',
            ...(typeof t.html === 'string'
              ? { html: recordingText(t.html, RecordingDetailLimits.html) }
              : {}),
            ...(typeof t.frameUrl === 'string' ? { frameUrl: recordingUrl(t.frameUrl) } : {}),
          },
        }
      : {}),
    ...(v.sensitive === true
      ? { sensitive: true }
      : typeof v.value === 'string'
        ? { value: recordingText(v.value, 2000) }
        : {}),
    ...(v.sensitive === true ? {} : { interaction: parseInteraction(v.interaction) }),
  };
}
