import { lazy, Suspense, useEffect, useState } from 'react';

import { OPEN_REPAIR_DIAGNOSTICS } from './repairModeNavigation';

const RepairDialog = lazy(() => import('./ApplicationRepairDialog'));

export default function RepairModeDialogHost() {
  const api = window.electron?.repairMode;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!api) return;
    const show = () => setOpen(true);
    const unsubscribe = api.onOpenDiagnostics(show);
    window.addEventListener(OPEN_REPAIR_DIAGNOSTICS, show);
    return () => {
      unsubscribe();
      window.removeEventListener(OPEN_REPAIR_DIAGNOSTICS, show);
    };
  }, [api]);

  if (!open || !api) return null;
  return (
    <Suspense fallback={null}>
      <RepairDialog api={api} onClose={() => setOpen(false)} />
    </Suspense>
  );
}
