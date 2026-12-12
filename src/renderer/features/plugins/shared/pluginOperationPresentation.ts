import { PluginOperationAction, PluginOperationStage } from '@shared/plugins/pluginOperation';

import { i18nService } from '@/services/i18n';

import {
  isPluginOperationCompletedRefreshFailure,
  isPluginOperationRecoveryPending,
  type PluginOperationFailure,
  PluginOperationFailureState,
} from './pluginOperationService';

type FailureContext = Pick<
  PluginOperationFailure,
  | 'action'
  | 'state'
  | 'failedStage'
  | 'operationUnconfirmed'
  | 'installSourceInUse'
  | 'mutationCompleted'
  | 'runtimeRecoveryPending'
  | 'inventoryRefreshOnly'
  | 'removalConfirmed'
>;
type PresentationContext = FailureContext & Pick<PluginOperationFailure, 'items'>;

const nextStepByStage: Partial<Record<PluginOperationStage, string>> = {
  [PluginOperationStage.EXTRACTING]: 'package',
  [PluginOperationStage.CONVERTING]: 'package',
  [PluginOperationStage.VALIDATING]: 'package',
  [PluginOperationStage.PREPARING_RUNTIME]: 'runtime',
  [PluginOperationStage.RESTARTING_GATEWAY]: 'runtime',
  [PluginOperationStage.CLEANING_PLUGIN_DATA]: 'removalData',
  [PluginOperationStage.CLEANING_UP]: 'recovery',
  [PluginOperationStage.ROLLING_BACK]: 'recovery',
};

const removalConfigurationNextStep: Partial<Record<PluginOperationStage, string>> = {
  [PluginOperationStage.APPLYING_CONFIGURATION]: 'removalPolicy',
  [PluginOperationStage.SAVING_CONFIGURATION]: 'removalConfiguration',
};

export const pluginOperationNeedsConfirmation = (
  operation: Pick<FailureContext, 'state' | 'operationUnconfirmed' | 'installSourceInUse'>,
) =>
  operation.state === PluginOperationFailureState.UNCONFIRMED ||
  operation.operationUnconfirmed === true ||
  operation.installSourceInUse === true;

const operationNextStep = (operation: FailureContext) => {
  const stage = operation.failedStage;
  if (!stage || pluginOperationNeedsConfirmation(operation)) return;
  const removalFollowup =
    operation.action === PluginOperationAction.REMOVE &&
    operation.state === PluginOperationFailureState.REFRESH_FAILED;
  const key =
    (removalFollowup ? removalConfigurationNextStep[stage] : undefined) ?? nextStepByStage[stage];
  if (key === 'package' && operation.action !== PluginOperationAction.INSTALL &&
      operation.action !== PluginOperationAction.UPDATE) return;
  return key ? i18nService.t(`pluginOperationFailureShortNext.${key}`) : undefined;
};

export const pluginOperationHasPendingRecovery = isPluginOperationRecoveryPending;

export function pluginOperationFailurePresentation(operation: PresentationContext): {
  title: string;
  nextStep?: string;
} {
  if (operation.action === PluginOperationAction.REMOVE && operation.removalConfirmed) {
    return { title: i18nService.t('pluginOperationCompleted.remove') };
  }
  if (pluginOperationHasPendingRecovery(operation)) {
    return { title: i18nService.t(`pluginOperationCompleted.${operation.action}`) };
  }
  if (isPluginOperationCompletedRefreshFailure(operation)) {
    return {
      title: i18nService.t('pluginOperationCompletedRefreshWarning')
        .replace('{outcome}', i18nService.t(`pluginOperationCompleted.${operation.action}`)),
    };
  }
  if ((operation.items?.length ?? 0) > 1) {
    return { title: i18nService.t('pluginOperationFailureTitle.batch') };
  }
  if (
    pluginOperationNeedsConfirmation(operation) &&
    (operation.state !== PluginOperationFailureState.COMMITTED ||
      operation.action === PluginOperationAction.REMOVE)
  ) {
    return { title: i18nService.t(`pluginOperationLabel.${operation.action}`) };
  }
  let titleKey = `pluginOperationFailureTitle.${operation.state}`;
  if (operation.state === PluginOperationFailureState.COMMITTED) {
    if (
      operation.action === PluginOperationAction.INSTALL ||
      operation.action === PluginOperationAction.UPDATE
    ) {
      titleKey = `pluginOperationFailureTitle.${operation.action}.${
        operation.mutationCompleted && !pluginOperationNeedsConfirmation(operation)
          ? 'completed'
          : 'committed'
      }`;
    }
  } else if (operation.state === PluginOperationFailureState.REFRESH_FAILED) {
    if (
      operation.mutationCompleted &&
      (operation.action === PluginOperationAction.ENABLE ||
        operation.action === PluginOperationAction.DISABLE)
    ) {
      return {
        title: i18nService.t(`pluginOperationCompleted.${operation.action}`),
        nextStep: operationNextStep(operation),
      };
    }
    if (
      operation.mutationCompleted &&
      (operation.action === PluginOperationAction.INSTALL ||
        operation.action === PluginOperationAction.UPDATE)
    ) {
      titleKey = `pluginOperationFailureTitle.${operation.action}.completed`;
    } else if (
      (operation.action === PluginOperationAction.ENABLE ||
        operation.action === PluginOperationAction.DISABLE) &&
      operation.failedStage === PluginOperationStage.CONFIRMING
    )
      titleKey = `pluginOperationFailureTitle.${operation.action}.followup_failed`;
    else if (
      operation.action === PluginOperationAction.REMOVE &&
      (operation.failedStage === PluginOperationStage.PREPARING_RUNTIME ||
        operation.failedStage === PluginOperationStage.RESTARTING_GATEWAY)
    ) {
      titleKey = 'pluginOperationFailureTitle.remove.recovery_failed';
    } else if (
      operation.action === PluginOperationAction.REMOVE &&
      operation.failedStage === PluginOperationStage.CLEANING_PLUGIN_DATA
    ) {
      titleKey = 'pluginOperationFailureTitle.remove.data_cleanup_failed';
    } else if (
      operation.action === PluginOperationAction.REMOVE &&
      (operation.failedStage === PluginOperationStage.APPLYING_CONFIGURATION ||
        operation.failedStage === PluginOperationStage.SAVING_CONFIGURATION ||
        operation.failedStage === PluginOperationStage.CONFIRMING)
    ) {
      titleKey = 'pluginOperationFailureTitle.remove.followup_failed';
    }
  } else if (operation.state === PluginOperationFailureState.FAILED) {
    titleKey =
      operation.action === PluginOperationAction.SYNC &&
      operation.failedStage === PluginOperationStage.REFRESHING_INVENTORY
        ? 'pluginOperationFailureTitle.refresh'
        : `pluginOperationFailureTitle.${operation.action}`;
  }
  const problem = pluginOperationNeedsConfirmation(operation)
    ? i18nService.t('pluginOperationFailureProblem.unconfirmed')
    : !operation.failedStage
      ? i18nService.t('pluginOperationFailureProblem.missingStage')
      : operation.failedStage === PluginOperationStage.CONFIRMING
        ? i18nService.t('pluginOperationFailureProblem.confirming')
        : i18nService
            .t('pluginOperationFailureProblem.stage')
            .replace(
              '{stage}',
              i18nService.t(`pluginOperationStageLabel.${operation.failedStage}`),
            );
  return {
    title: i18nService.t(titleKey).replace('{problem}', problem),
    nextStep: operationNextStep(operation),
  };
}
