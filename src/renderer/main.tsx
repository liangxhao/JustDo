import './index.css';

import { createRoot } from 'react-dom/client';

import { hydratePreferences } from '@/services/rendererPreferences';
import { WindowShell } from '@/app/shell/window/WindowTitleBar';
import { ToastProvider } from '@/app/shell/toast-context';

async function start() {
  await hydratePreferences();
  const root = createRoot(document.getElementById('root')!);
  if (window.harness.windowControls) root.render(<WindowShell />);
  const { Desktop } = await import('@/app/App');
  root.render(<ToastProvider><WindowShell><Desktop /></WindowShell></ToastProvider>);
}

void start();
