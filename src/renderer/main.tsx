import './index.css';

import { createRoot } from 'react-dom/client';

import { hydratePreferences } from '@/services/rendererPreferences';
import { WindowShell } from '@/app/shell/window/WindowTitleBar';

async function start() {
  await hydratePreferences();
  const root = createRoot(document.getElementById('root')!);
  if (window.harness.windowControls) root.render(<WindowShell />);
  const { Desktop } = await import('@/app/App');
  root.render(<WindowShell><Desktop /></WindowShell>);
}

void start();
