import './base.css';

import { createRoot } from 'react-dom/client';

import { hydratePreferences } from './preferences-store';
import { WindowShell } from './window-chrome';

async function start() {
  await hydratePreferences();
  const root = createRoot(document.getElementById('root')!);
  if (window.harness.windowControls) root.render(<WindowShell />);
  const { Desktop } = await import('./desktop');
  root.render(<WindowShell><Desktop /></WindowShell>);
}

void start();
