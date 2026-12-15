import { chromeApi } from './chromeApi.js';
import { localize, perform, request, say } from './extensionUi.js';

const commands = document.querySelector<HTMLDivElement>('#commands')!;
const share = document.querySelector<HTMLButtonElement>('#share')!;
const unshare = document.querySelector<HTMLButtonElement>('#unshare')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const settings = document.querySelector<HTMLButtonElement>('#settings')!;
const status = document.querySelector('#status')!;
const access = document.querySelector('#access-mode')!;
const current = async () => (await chromeApi.tabs.query({ active: true, currentWindow: true }))[0];

async function render() {
  const tab = await current();
  const state = await request('state', { tabId: tab?.id });
  commands.hidden = !state.connected;
  const all = state.accessMode === 'all';
  access.textContent = say(all ? 'all' : 'selected');
  share.hidden = !tab || !!state.shared;
  unshare.hidden = all || !state.shared;
  pause.hidden = !all || !state.shared;
  share.textContent = say(state.paused ? 'resume' : 'share');
  status.textContent = state.page ? say('sharedPage', state.page) :
    say(state.connected ? 'connected' : 'disconnected');
}

share.addEventListener('click', () => void perform(share, async () => {
  const tab = await current();
  if (!tab || !(await request('share', { tabId: tab.id, windowId: tab.windowId })).shared) throw new Error(say('shareFailed'));
}, render));
unshare.addEventListener('click', () => void perform(unshare, async () => { await request('unshare', { tabId: (await current())?.id }); }, render));
pause.addEventListener('click', () => void perform(pause, async () => { await request('pause', { tabId: (await current())?.id }); }, render));
settings.addEventListener('click', () => { void chromeApi.runtime.openOptionsPage(); });

localize();
void render();
