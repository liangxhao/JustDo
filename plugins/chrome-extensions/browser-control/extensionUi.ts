import { chromeApi } from './chromeApi.js';
import type { ChromeAccessMode } from './contract.js';

export const say = (key: string, substitution?: string) => chromeApi.i18n.getMessage(key, substitution);
type ExtensionState = { connected?: boolean; shared?: boolean; paused?: boolean; page?: string; automatic?: boolean; accessMode?: ChromeAccessMode };
export const request = (action: string, input?: { pairing?: string; tabId?: number; windowId?: number; mode?: string }) =>
  chromeApi.runtime.sendMessage({ action, ...input }).catch(() => ({})) as Promise<ExtensionState>;

export function localize() {
  document.documentElement.lang = navigator.language;
  document.title = say('extensionName');
  for (const item of document.querySelectorAll<HTMLElement>('[data-i18n]')) item.textContent = say(item.dataset.i18n ?? '');
}

export async function perform(control: HTMLButtonElement | HTMLInputElement, action: () => Promise<void>, render: () => Promise<void>) {
  control.disabled = true;
  const error = document.querySelector('#error')!;
  error.textContent = '';
  try { await action(); }
  catch (failure) { error.textContent = failure instanceof Error ? failure.message : say('actionFailed'); }
  finally { control.disabled = false; await render(); }
}
