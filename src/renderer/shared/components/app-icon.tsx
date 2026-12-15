import { Squares2X2Icon } from '@heroicons/react/24/outline';
import { type ReactNode, useState } from 'react';

import { selectMcpAppIcon } from '@shared/plugins/mcp-app-icons.js';
import type { PanelApp } from '@shared/protocol.js';
import './app-icon.css';

export function AppIcon({ app, fallback }: { app: Pick<PanelApp, 'id' | 'name' | 'icons'>; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const initials = Array.from(app.name.trim()).slice(0, 2).join('').toLocaleUpperCase();
  return <span className="workspace-app-icon" data-app-icon={app.id} aria-hidden="true">
    {(['light', 'dark'] as const).map(theme => {
      const icon = selectMcpAppIcon(app.icons, theme, failed);
      return <span key={theme} data-app-icon-theme={theme}>
        {icon ? <img src={icon.src} alt="" referrerPolicy="no-referrer"
          onError={() => setFailed(current => current.includes(icon.src) ? current : [...current, icon.src])} /> :
          fallback ?? <span className="workspace-app-icon-fallback">{initials || <Squares2X2Icon />}</span>}
      </span>;
    })}
  </span>;
}
