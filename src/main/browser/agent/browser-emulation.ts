import type { WebContents } from 'electron';

import { acquireBrowserDebugger } from './browser-debugger.js';
import type { BrowserDialogContext } from './browser-dialog.js';

type Viewport = { width: number; height: number };
type Device = {
  viewport: Viewport;
  screen?: Viewport;
  scale: number;
  userAgent?: string;
  mobile: boolean;
  touch: boolean;
};

const mobileSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
const mobileChrome = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.7827.55 Mobile Safari/537.36';

const phone = (width: number, height: number, screenWidth: number, screenHeight: number, scale: number, userAgent: string): Device => ({
  viewport: { width, height }, screen: { width: screenWidth, height: screenHeight }, scale, userAgent, mobile: true, touch: true,
});

const devices = {
  'iPhone 13': phone(390, 664, 390, 844, 3, mobileSafari.replace('OS 17_5', 'OS 15_0')),
  'iPhone 13 landscape': phone(750, 342, 844, 390, 3, mobileSafari.replace('OS 17_5', 'OS 15_0')),
  'iPhone 14': phone(390, 664, 390, 844, 3, mobileSafari.replace('OS 17_5', 'OS 16_0')),
  'iPhone 14 Pro': phone(393, 660, 393, 852, 3, mobileSafari.replace('OS 17_5', 'OS 16_0')),
  'iPhone 15': phone(393, 659, 393, 852, 3, mobileSafari),
  'iPhone 15 Pro': phone(393, 659, 393, 852, 3, mobileSafari),
  'iPhone 15 Pro Max': phone(430, 739, 430, 932, 3, mobileSafari),
  'Pixel 5': phone(393, 727, 393, 851, 2.75, mobileChrome.replace('Android 14; Pixel 7', 'Android 11; Pixel 5')),
  'Pixel 7': phone(412, 839, 412, 915, 2.625, mobileChrome),
  'Galaxy S9+': phone(320, 658, 320, 658, 4.5, mobileChrome.replace('Android 14; Pixel 7', 'Android 8.0.0; SM-G965U Build/R16NW')),
  'iPad Mini': phone(768, 1024, 768, 1024, 2, 'Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1'),
  'iPad (gen 7)': phone(810, 1080, 810, 1080, 2, 'Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1'),
  'Galaxy Tab S4': phone(712, 1138, 712, 1138, 2.25, mobileChrome.replace('Pixel 7', 'SM-T835').replace(' Mobile Safari', ' Safari')),
  'Desktop 1280x720': { viewport: { width: 1280, height: 720 }, scale: 1, mobile: false, touch: false },
  'Desktop Chrome HiDPI': {
    viewport: { width: 1280, height: 720 }, screen: { width: 1792, height: 1120 }, scale: 2, mobile: false, touch: false,
  },
} satisfies Record<string, Device>;

export const browserEmulationDevices = Object.keys(devices) as (keyof typeof devices)[];

export interface BrowserEmulationRequest {
  device?: string;
  viewport?: Viewport;
  colorScheme?: 'light' | 'dark' | 'none';
  timezoneId?: string;
  locale?: string;
}

type EmulationField = keyof BrowserEmulationRequest;
type DebuggerLease = ReturnType<typeof acquireBrowserDebugger>;

interface AppliedEmulation {
  lease: DebuggerLease;
  fields: Set<EmulationField>;
  userAgent: string;
  destroyed(): void;
  retiring?: Promise<void>;
}

function notDispatched(message: string) {
  return Object.assign(new Error(message), { code: 'BROWSER_NOT_DISPATCHED' });
}

function assertCurrent({ page, current, signal }: BrowserDialogContext) {
  if (signal?.aborted || page.isDestroyed() || !current()) throw notDispatched('The browser page changed before emulation.');
}

function validate(request: BrowserEmulationRequest): Device | undefined {
  const { device, viewport, colorScheme, timezoneId, locale } = request;
  if (device || viewport || colorScheme || timezoneId || locale) {
    if (viewport && ![viewport.width, viewport.height].every(value => Number.isInteger(value) && value >= 1 && value <= 8192))
      throw notDispatched('Browser viewport width and height must each be an integer between 1 and 8192.');
    if (device !== undefined && !Object.hasOwn(devices, device)) throw notDispatched('The browser device preset is unknown.');
    if (colorScheme !== undefined && !['light', 'dark', 'none'].includes(colorScheme))
      throw notDispatched('The browser color scheme is unsupported.');
    try {
      if (timezoneId !== undefined) new Intl.DateTimeFormat('en-US', { timeZone: timezoneId });
      if (locale !== undefined && Intl.getCanonicalLocales(locale).length !== 1)
        throw new RangeError('Expected one locale');
    } catch { throw notDispatched('The browser locale or time zone is unsupported.'); }
    return device ? devices[device as keyof typeof devices] : undefined;
  }
  throw notDispatched('Choose at least one browser emulation setting.');
}

async function command(lease: DebuggerLease, method: string, parameters?: object) {
  if (!lease.active()) throw notDispatched('The approved browser debugger is no longer attached.');
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      lease.session.sendCommand(method, parameters),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Browser debugger emulation timed out.')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createBrowserEmulation() {
  const settings = new Map<WebContents, AppliedEmulation>();

  function retire(page: WebContents, entry: AppliedEmulation) {
    if (entry.retiring) return entry.retiring;
    entry.retiring = Promise.resolve().then(async () => {
      try {
        const resets: Promise<void>[] = [];
        const restore = (method: string, parameters?: object) => {
          resets.push(command(entry.lease, method, parameters).catch(() => {}));
        };
        if (entry.lease.active()) {
          if (entry.fields.has('device') || entry.fields.has('viewport')) restore('Emulation.clearDeviceMetricsOverride');
          if (entry.fields.has('device')) {
            restore('Emulation.setTouchEmulationEnabled', { enabled: false });
            restore('Emulation.setUserAgentOverride', { userAgent: entry.userAgent });
          }
          if (entry.fields.has('colorScheme')) restore('Emulation.setEmulatedMedia', { features: [] });
          if (entry.fields.has('timezoneId')) restore('Emulation.setTimezoneOverride', { timezoneId: '' });
          if (entry.fields.has('locale')) restore('Emulation.setLocaleOverride', { locale: '' });
          await Promise.all(resets);
        }
      } finally {
        page.off('destroyed', entry.destroyed);
        entry.lease.release();
        if (settings.get(page) === entry) settings.delete(page);
      }
    });
    return entry.retiring;
  }

  async function apply(context: BrowserDialogContext, request: BrowserEmulationRequest) {
    assertCurrent(context);
    const device = validate(request);
    const { page } = context;
    let entry = settings.get(page);
    if (entry?.retiring) {
      await entry.retiring;
      entry = settings.get(page);
    }
    assertCurrent(context);
    if (entry && !entry.lease.active()) {
      await retire(page, entry);
      entry = undefined;
    }
    if (!entry) {
      const next: AppliedEmulation = {
        userAgent: page.getUserAgent(), lease: acquireBrowserDebugger(page), fields: new Set(),
        destroyed: () => { void retire(page, next); },
      };
      page.once('destroyed', next.destroyed);
      settings.set(page, next);
      entry = next;
    }

    const applied: EmulationField[] = [];
    let dispatched = false;
    const send = (field: EmulationField, method: string, parameters?: object) => {
      assertCurrent(context);
      if (entry.retiring) throw notDispatched('The browser emulation is retiring.');
      entry.fields.add(field);
      dispatched = true;
      return command(entry.lease, method, parameters);
    };

    try {
      if (device) {
        const screen = device.screen ?? device.viewport;
        const landscape = device.viewport.width > device.viewport.height;
        await send('device', 'Emulation.setUserAgentOverride', { userAgent: device.userAgent ?? entry.userAgent });
        await send('device', 'Emulation.setDeviceMetricsOverride', {
          mobile: device.mobile, width: device.viewport.width, height: device.viewport.height, deviceScaleFactor: device.scale,
          screenWidth: screen.width, screenHeight: screen.height,
          screenOrientation: { angle: device.mobile && landscape ? 90 : 0,
            type: device.mobile && !landscape ? 'portraitPrimary' : 'landscapePrimary' },
        });
        await send('device', 'Emulation.setTouchEmulationEnabled', { enabled: device.touch });
        applied.push('device');
      }
      if (request.viewport) {
        const { width, height } = request.viewport;
        await send('viewport', 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        applied.push('viewport');
      }
      if (request.colorScheme !== undefined) {
        await send('colorScheme', 'Emulation.setEmulatedMedia', {
          features: request.colorScheme === 'none' ? [] : [{ name: 'prefers-color-scheme', value: request.colorScheme }],
        });
        applied.push('colorScheme');
      }
      if (request.timezoneId !== undefined) {
        await send('timezoneId', 'Emulation.setTimezoneOverride', { timezoneId: request.timezoneId });
        applied.push('timezoneId');
      }
      if (request.locale !== undefined) {
        await send('locale', 'Emulation.setLocaleOverride', { locale: request.locale });
        applied.push('locale');
      }
      assertCurrent(context);
      return { ok: true, applied };
    } catch (error) {
      await retire(page, entry);
      if (!dispatched) throw error;
      throw Object.assign(new Error('The browser did not confirm all emulation settings.'), { code: 'TOOL_OUTCOME_UNKNOWN' });
    }
  }

  return {
    apply,
    async dispose() { await Promise.all([...settings].map(([page, entry]) => retire(page, entry))); },
  };
}
