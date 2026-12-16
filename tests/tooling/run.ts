import { runDesktop } from '../../src/main/application.js';
import { app } from 'electron';
import { verifyDesktop } from './desktop.js';
import { verifySessionExportFormatting } from '../renderer/session-export.js';
import { verifySessionExportDiagram } from '../renderer/session-export-diagram.js';

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
runDesktop({ async run(...args) {
  await verifySessionExportFormatting();
  if (!args[3]) await verifySessionExportDiagram(args[0], args[2]);
  await verifyDesktop(...args);
}, live: process.argv.includes('--live-test') });
