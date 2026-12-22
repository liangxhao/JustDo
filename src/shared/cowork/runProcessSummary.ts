import { readRunExecutionTiming, type RunExecutionOutcome, type SessionRunTiming } from './sessionRun';

export interface RunProcessSummary {
  runId: string;
  outcome: RunExecutionOutcome;
  durationMs?: number;
}

export function readRunProcessSummary(receipt: SessionRunTiming): RunProcessSummary | undefined {
  if (!receipt.rootRunId || !receipt.executionOutcome) return undefined;
  const timing = readRunExecutionTiming(receipt.executionTiming?.startedAt, receipt.executionTiming?.endedAt);
  return {
    runId: receipt.rootRunId,
    outcome: receipt.executionOutcome,
    durationMs: timing ? timing.endedAt - timing.startedAt : undefined,
  };
}

const copy = {
  zh: {
    details: '处理过程', completed: '已完成', failed: '执行失败', interrupted: '已中断',
    elapsed: { completed: '已完成，用时 {duration}', failed: '执行失败，用时 {duration}', interrupted: '已中断，用时 {duration}' },
    hour: '小时', minute: '分钟', second: '秒',
  },
  en: {
    details: 'Process details', completed: 'Completed', failed: 'Failed', interrupted: 'Interrupted',
    elapsed: { completed: 'Completed in {duration}', failed: 'Failed after {duration}', interrupted: 'Interrupted after {duration}' },
    hour: 'h', minute: 'min', second: 's',
  },
};

export function formatRunProcessSummary(summary: RunProcessSummary | undefined, language: 'zh' | 'en'): string {
  const labels = copy[language];
  if (!summary) return labels.details;
  const { outcome, durationMs } = summary;
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return labels[outcome];

  const seconds = Math.floor(durationMs / 1_000);
  const units = [
    [Math.floor(seconds / 3_600), labels.hour],
    [Math.floor((seconds % 3_600) / 60), labels.minute],
    [seconds % 60, labels.second],
  ] as const;
  const duration = units.filter(([value]) => value > 0).map(([value, unit]) => `${value} ${unit}`).join(' ');
  return labels.elapsed[outcome].replace('{duration}', duration || `0 ${labels.second}`);
}
