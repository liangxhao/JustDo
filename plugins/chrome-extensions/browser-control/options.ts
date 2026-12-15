import { localize, perform, request, say } from './extensionUi.js';

const form = document.querySelector<HTMLFormElement>('#pair-form')!;
const input = document.querySelector<HTMLInputElement>('#pairing')!;
const automatic = document.querySelector<HTMLButtonElement>('#automatic')!;
const disconnect = document.querySelector<HTMLButtonElement>('#disconnect')!;
const status = document.querySelector('#status')!;
const modes = document.querySelectorAll<HTMLInputElement>('input[name="access-mode"]');

async function render() {
  const state = await request('state');
  form.querySelector('button')!.disabled = !!state.connected;
  automatic.disabled = !!state.connected;
  disconnect.disabled = !state.connected && !state.automatic;
  for (const mode of modes) mode.checked = mode.value === (state.accessMode ?? 'selected');
  status.textContent = say(state.connected ? 'paired' : state.automatic ? 'waitingDesktop' : 'disconnected');
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void perform(form.querySelector('button')!, async () => {
    if (!(await request('connect', { pairing: input.value })).connected) throw new Error(say('pairFailed'));
    input.value = '';
  }, render);
});
automatic.addEventListener('click', () => void perform(automatic, async () => { await request('automatic'); }, render));
disconnect.addEventListener('click', () => void perform(disconnect, async () => { await request('disconnect'); }, render));
for (const mode of modes) {
  mode.addEventListener('change', () => void perform(mode, async () => { await request('mode', { mode: mode.value }); }, render));
}

localize();
void render();
