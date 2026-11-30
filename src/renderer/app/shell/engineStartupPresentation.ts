import type { EngineStartupStage } from '@shared/openclaw/engineStartupProgress';

import { i18nService } from '@/services/i18n';

export function engineStartupStageLabel(stage: EngineStartupStage): string {
  return i18nService.t(`engineStartupStage_${stage}`);
}
