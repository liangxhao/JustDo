import '@/app/shell/repair/repairMode.css';

import { ArrowRightIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { useId } from 'react';

import { openRepairDiagnostics } from '@/app/shell/repair/repairModeNavigation';
import { i18nService } from '@/services/i18n';

export default function RepairDiagnosticsCard() {
  const title = useId();
  if (!window.electron?.repairMode) return null;

  return (
    <section className="repair-settings-card" aria-labelledby={title}>
      <span className="repair-panel-mark" aria-hidden="true"><ShieldCheckIcon /></span>
      <div>
        <h3 id={title}>{i18nService.t('repairModeTitle')}</h3>
        <p>{i18nService.t('repairModeSettingsDescription')}</p>
      </div>
      <button
        className="repair-button repair-button-primary"
        type="button"
        onClick={openRepairDiagnostics}
      >
        {i18nService.t('repairModeBegin')}
        <ArrowRightIcon aria-hidden="true" />
      </button>
    </section>
  );
}
