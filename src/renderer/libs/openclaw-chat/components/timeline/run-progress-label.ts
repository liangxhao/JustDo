import { i18nService } from '@/services/i18n';

import type { RunActivity, RunProgressStage, RunRetryProgress } from '../../model/turn/run-activity';
import { resolveToolDisplay } from '../tools/tool-display';

const runProgressLabelKeys = {
  starting: 'coworkWorkingStarting',
  queued: 'coworkWorkingQueued',
  preparing: 'coworkWorkingPreparing',
  'preparing-workspace': 'coworkWorkingWorkspace',
  'starting-model': 'coworkWorkingModelStart',
  'memory-flushing': 'coworkWorkingMemory',
  'receiving-model': 'coworkWorkingModelStream',
  'generating-tool-input': 'coworkWorkingToolInput',
  'preparing-tool': 'coworkWorkingToolReady',
  compacting: 'coworkCompactionInProgress',
  'waiting-model': 'coworkWorkingWaiting',
  'waiting-continuation': 'coworkWorkingWaitingContinuation',
  thinking: 'coworkWorkingThinking',
  responding: 'coworkWorkingResponding',
  'running-tool': 'coworkWorkingTool',
  retrying: 'coworkWorkingRetrying',
} as const satisfies Record<RunProgressStage, string>;

export function runProgressLabelKey(
  stage: RunProgressStage = 'starting',
  activity?: Readonly<RunActivity>,
): string {
  return stage === 'waiting-continuation' && activity?.continuation?.waitingForSubtasks
    ? 'coworkWorkingWaitingSubtasks'
    : runProgressLabelKeys[stage];
}

const format = (key: string, value: number, field = 'count') =>
  i18nService.t(key).replace(`{${field}}`, value.toLocaleString(i18nService.getLanguage()));

export function retryProgressDetail(retry: RunRetryProgress, now: number): string | undefined {
  const parts: string[] = [];
  if (retry.retryAttempt !== undefined && retry.maxRetries !== undefined) {
    parts.push(i18nService.t('coworkProgressRetryCount')
      .replace('{attempt}', String(retry.retryAttempt))
      .replace('{max}', String(retry.maxRetries)));
  }
  if (retry.retryAt !== undefined && now < retry.retryAt)
    parts.push(format('coworkProgressRetryIn', Math.ceil((retry.retryAt - now) / 1_000), 'seconds'));
  return parts.length ? parts.join(' · ') : undefined;
}

/** Counters use the existing UI clock and stay outside the live region announcing stages. */
export function runProgressDetail(
  activity: Readonly<RunActivity> | undefined,
  now: number,
): string | undefined {
  if (!activity) return undefined;
  const parts: string[] = [];
  const progress = activity.progress;
  if (progress?.kind === 'tool-input' || progress?.kind === 'tool') {
    parts.push(resolveToolDisplay(progress.name).title);
    if (progress.kind === 'tool-input' && progress.receivedChars > 0)
      parts.push(format('coworkProgressReceivedChars', progress.receivedChars));
    if (progress.kind === 'tool') {
      if (progress.summary) parts.push(progress.summary.slice(0, 240));
      else if (progress.outputChars)
        parts.push(format('coworkProgressOutputChars', progress.outputChars));
    }
  } else if (progress?.kind === 'model-stream' && progress.receivedChars > 0) {
    parts.push(format('coworkProgressReceivedChars', progress.receivedChars));
  }
  if (activity.stage === 'retrying' && activity.retryReason !== 'tool_call_format') {
    const retry = retryProgressDetail(activity, now);
    if (retry) parts.push(retry);
  } else if (activity.lastModelActivityAt !== null && progress) {
    const seconds = Math.max(0, Math.floor((now - activity.lastModelActivityAt) / 1_000));
    parts.push(
      seconds < 1
        ? i18nService.t('coworkProgressUpdatedNow')
        : format('coworkProgressUpdatedAgo', seconds, 'seconds'),
    );
  }
  return parts.length ? parts.join(' · ') : undefined;
}
