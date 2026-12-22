import { type ApplicationRepairModeApi, RepairMode } from '@shared/app/repairMode';
import { useSyncExternalStore } from 'react';

import { i18nService } from '@/services/i18n';

import GatewayConfigRecovery from './GatewayConfigRecovery';
import RepairModePanel from './RepairModePanel';

function subscribe(listener: () => void): () => void {
  return i18nService.subscribe(listener);
}

function getLanguage() {
  return i18nService.getLanguage();
}

export default function ApplicationRepairDialog({
  api,
  onClose,
}: {
  api: ApplicationRepairModeApi;
  onClose: () => void;
}) {
  const language = useSyncExternalStore(subscribe, getLanguage);
  return (
    <RepairModePanel
      mode={RepairMode.Application}
      api={api}
      language={language}
      onClose={onClose}
      renderGatewayConfigRecovery={onHandoffChange => (
        <GatewayConfigRecovery onHandoffChange={onHandoffChange} />
      )}
    />
  );
}
