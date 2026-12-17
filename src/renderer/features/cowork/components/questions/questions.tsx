import type { QuestionBatch } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { PlanReview } from '../approvals/plan-review';
import { QuestionWizard } from './question-wizard';

export function Questions({ batch, runId, sourceLabel, visible, disabled }: {
  batch: QuestionBatch; runId: string; sourceLabel?: string; visible: boolean; disabled: boolean;
}) {
  const language = useLanguage();
  return <QuestionWizard batch={batch} sourceLabel={sourceLabel} visible={visible} disabled={disabled}
    language={language} renderDetail={detail => <PlanReview detail={detail} />}
    answer={answers => window.harness.answer(runId, batch.id, answers)} />;
}
