import { runDesktop } from '../../src/main/application.js';
import { app } from 'electron';
import { verifyDesktop } from './desktop.js';
import { verifySessionExportFormatting } from '../renderer/session-export.js';

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
runDesktop({ async run(...args) {
  await verifySessionExportFormatting();
  await verifyDesktop(...args);
}, live: process.argv.includes('--live-test') });
