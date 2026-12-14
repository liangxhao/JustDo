import { runDesktop } from '../src/main/desktop.js';
import { app, nativeImage } from 'electron';
import { verifyDesktop } from './desktop.js';
import { verifySessionExportFormatting } from './session-export.js';

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
let observed = false;
runDesktop({ executor: {
  async prepare() { return 'Fixture window'; },
  target() { return observed ? 'Fixture window' : undefined; },
  reset() { observed = false; },
  async execute(action) {
    if (action.action === 'screenshot') {
      observed = true;
      const image = nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 255), { width: 32, height: 32 });
      return { text: 'Fixture observation', image: image.toPNG().toString('base64') };
    }
    if (observed && action.action === 'click' && action.x === 8 && action.y === 7) return { text: 'Fixture click' };
    throw new Error('Unexpected action');
  },
}, async run(...args) {
  await verifySessionExportFormatting();
  await verifyDesktop(...args);
}, live: process.argv.includes('--live-test') });
