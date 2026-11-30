import { useState } from 'react';
import { createPortal } from 'react-dom';

import EngineStartupDetailsModal from '@/app/shell/EngineStartupDetailsModal';
import { useEngineReadiness } from '@/app/shell/startup/routing/useEngineReadiness';
import { i18nService } from '@/services/i18n';

export function EngineStartupDetailsButton() {
  const { startupProgress } = useEngineReadiness();
  const [open, setOpen] = useState(false);
  if (!startupProgress) return null;

  return (
    <div className="py-5">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {i18nService.t('engineStartupDetails')}
      </button>
      {open && createPortal(
        <EngineStartupDetailsModal progress={startupProgress} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </div>
  );
}
