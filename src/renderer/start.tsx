import './base.css';

import { createRoot } from 'react-dom/client';

import { hydratePreferences } from './preferences-store';

async function start() {
  await hydratePreferences();
  const { Desktop } = await import('./desktop');
  createRoot(document.getElementById('root')!).render(<Desktop />);
}

void start();
