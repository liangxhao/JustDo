import {
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  GLOBAL_SHORTCUT_ACTIONS,
  type GlobalShortcutAction,
  hasGlobalShortcutConflict,
  readGlobalShortcuts,
  readLocalShortcuts,
  type ShortcutSaveResult,
  type ShortcutSettingsDraft,
  type ShortcutSettingsSnapshot,
  supportsGlobalShortcuts,
  toGlobalAccelerator,
  validateShortcutSettings,
} from '../../../shared/app/shortcuts';

type NativeShortcuts = {
  register: (accelerator: string, onActivate: () => void) => boolean;
  unregister: (accelerator: string) => void;
};

type ShortcutServiceOptions = {
  platform: string;
  native: NativeShortcuts;
  onActivate: (action: GlobalShortcutAction) => void;
};

// Windows callbacks include auto-repeat and do not expose key-up. Wait beyond the initial repeat delay.
const GLOBAL_SHORTCUT_QUIET_PERIOD_MS = 1_200;

export class ShortcutService {
  private settings: ShortcutSettingsDraft = {
    local: { ...DEFAULT_SHORTCUTS },
    global: { ...DEFAULT_GLOBAL_SHORTCUTS },
  };
  private registered = new Map<string, GlobalShortcutAction>();
  private readonly lastActivation = new Map<string, number>();
  private captureOwner?: object;
  private stopped = false;

  constructor(private readonly options: ShortcutServiceOptions) {}

  initialize(local: unknown, global: unknown): void {
    this.settings = {
      local: readLocalShortcuts(local, this.options.platform),
      global: readGlobalShortcuts(
        supportsGlobalShortcuts(this.options.platform) ? global : undefined,
      ),
    };
    this.registerSavedShortcuts();
  }

  getLocalSettings(): ShortcutSettingsDraft['local'] {
    return { ...this.settings.local };
  }

  getSettings(): ShortcutSettingsSnapshot {
    const { global } = this.settings;
    const globalStatus: ShortcutSettingsSnapshot['globalStatus'] = {
      showApp: 'unset',
      newChat: 'unset',
      search: 'unset',
    };
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const value = global[action];
      if (!value) continue;
      const accelerator = toGlobalAccelerator(value);
      globalStatus[action] =
        accelerator && this.registered.get(accelerator) === action ? 'registered' : 'unavailable';
    }
    return { local: this.getLocalSettings(), global: { ...global }, globalStatus };
  }

  save(value: unknown, persist: (settings: ShortcutSettingsDraft) => void): ShortcutSaveResult {
    if (this.stopped || this.captureOwner) return { success: false, code: 'io' };
    const validationError = validateShortcutSettings(value, this.options.platform);
    if (validationError) return { success: false, ...validationError };
    const draft = value as ShortcutSettingsDraft;
    const next = {
      local: readLocalShortcuts(draft.local, this.options.platform),
      global: readGlobalShortcuts(draft.global),
    };
    const staged = new Map<string, GlobalShortcutAction>();
    const added: string[] = [];
    if (supportsGlobalShortcuts(this.options.platform)) {
      for (const action of GLOBAL_SHORTCUT_ACTIONS) {
        const binding = next.global[action];
        const accelerator = binding && toGlobalAccelerator(binding);
        if (!accelerator) continue;
        if (this.registered.has(accelerator)) {
          staged.set(accelerator, action);
        } else if (this.register(accelerator)) {
          staged.set(accelerator, action);
          added.push(accelerator);
        } else if (binding !== this.settings.global[action]) {
          this.unregister(added);
          return { success: false, code: 'unavailable', scope: 'global', action };
        }
      }
    }
    try {
      persist(next);
    } catch (error) {
      this.unregister(added);
      console.warn(
        `[ShortcutService] Failed to save settings ${JSON.stringify({
          error: error instanceof Error ? error.message : 'Unknown error',
        })}`,
      );
      return { success: false, code: 'io' };
    }

    const retired = [...this.registered.keys()].filter(accelerator => !staged.has(accelerator));
    this.settings = next;
    this.registered = staged;
    this.unregister(retired);
    return { success: true, settings: this.getSettings() };
  }

  beginCapture(owner: object): boolean {
    if (this.stopped || (this.captureOwner && this.captureOwner !== owner)) return false;
    if (this.captureOwner === owner) return true;
    this.captureOwner = owner;
    // Releasing and reacquiring owned keys lets us report a failed re-registration.
    this.unregister(this.registered.keys());
    this.registered.clear();
    return true;
  }

  endCapture(owner: object): void {
    if (this.captureOwner !== owner) return;
    this.captureOwner = undefined;
    this.registerSavedShortcuts();
  }

  dispose(): void {
    this.stopped = true;
    this.captureOwner = undefined;
    this.unregister(this.registered.keys());
    this.registered.clear();
  }

  private registerSavedShortcuts(): void {
    if (this.stopped || !supportsGlobalShortcuts(this.options.platform)) return;
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const value = this.settings.global[action];
      const accelerator = value && toGlobalAccelerator(value);
      if (!accelerator || this.registered.has(accelerator)) continue;
      if (hasGlobalShortcutConflict(this.settings, action, this.options.platform)) continue;
      if (this.register(accelerator)) this.registered.set(accelerator, action);
    }
  }

  private register(accelerator: string): boolean {
    try {
      return this.options.native.register(accelerator, () => {
        if (this.stopped || this.captureOwner) return;
        const action = this.registered.get(accelerator);
        if (!action) return;
        const now = performance.now();
        const previous = this.lastActivation.get(accelerator);
        this.lastActivation.set(accelerator, now);
        if (previous === undefined || now - previous >= GLOBAL_SHORTCUT_QUIET_PERIOD_MS) {
          this.options.onActivate(action);
        }
      });
    } catch {
      return false;
    }
  }

  private unregister(accelerators: Iterable<string>): void {
    for (const accelerator of accelerators) {
      this.options.native.unregister(accelerator);
      this.lastActivation.delete(accelerator);
    }
  }
}
