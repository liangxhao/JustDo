import { openRepairDiagnostics } from '@/app/shell/repair/repairModeNavigation';
import { i18nService } from '@/services/i18n';

export default function RepairDiagnosticsButton() {
  if (!window.electron?.repairMode) return null;

  return (
    <div className="flex justify-end border-t border-border/60 pt-2">
      <button
        type="button"
        aria-haspopup="dialog"
        className="min-h-8 rounded-md px-2 text-xs text-secondary hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        onClick={openRepairDiagnostics}
      >
        {i18nService.t('repairModeBegin')}
      </button>
    </div>
  );
}
