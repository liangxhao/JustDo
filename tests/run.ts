import { runDesktop } from '../src/main/desktop.js';
import { app } from 'electron';
import { verifyDesktop } from './desktop.js';

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
runDesktop({ run: verifyDesktop, live: process.argv.includes('--live-test') });
