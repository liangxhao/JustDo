import { useRef, useState } from 'react';

import type { AnswerItem, QuestionBatch } from '../protocol.js';
import { useLanguage } from './i18n';

const labels = {
  zh: { skip: '跳过此题', reply: '提交回答', heading: '需要你确认', several: '可多选', custom: '其他回答',
    next: '定位未答题', progress: '已处理', failed: '回答未提交，请查看当前问题。' },
  en: { skip: 'Skip this question', reply: 'Submit answers', heading: 'Your input is needed', several: 'Choose any', custom: 'Your answer',
    next: 'Go to unanswered', progress: 'Reviewed', failed: 'Could not submit. Check the current question.' },
};

export function Questions({ batch, runId }: { batch: QuestionBatch; runId: string }) {
  const t = labels[useLanguage()];
  const form = useRef<HTMLFormElement>(null);
  const [answers, update] = useState<AnswerItem[]>(() => batch.questions.map(q => ({ id: q.id, selected: [] })));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const replace = (index: number, patch: Partial<AnswerItem>) => {
    setFailed(false);
    update(previous => previous.map((a, i) => i === index ? { ...a, skipped: false, ...patch } : a));
  };
  const answered = answers.map(answer => !!(answer.skipped || answer.selected.length || answer.custom?.trim()));
  const complete = !answered.includes(false);
  const submit = async () => {
    if (busy || !complete) return;
    setBusy(true);
    try {
      await window.harness.answer(runId, batch.id, answers.map(answer => ({
        ...answer, custom: answer.custom?.trim() || undefined,
      })));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return <form id="pending-question" className="pending-question" ref={form} onSubmit={event => {
    event.preventDefault();
    void submit();
  }}>
    <h3>{t.heading}</h3>
    {batch.questions.map(({ question, options, multiSelect, id, header }, index) => {
      const answer = answers[index];
      return <fieldset key={id} disabled={busy} data-reviewed={answered[index]}>
        <legend>{header && <small>{header} · </small>}{question}{multiSelect && <small> · {t.several}</small>}</legend>
        {options?.map(({ label, description }, i) => <label key={i}>
          <input type={multiSelect ? 'checkbox' : 'radio'} name={'choice-' + index}
            checked={answer.selected.includes(label)}
            onChange={event => {
              if (!multiSelect) replace(index, { selected: [label], custom: '' });
              else replace(index, { selected: event.target.checked
                ? [...answer.selected, label] : answer.selected.filter(item => item !== label) });
            }} />
          <span>{label}{description && <small>{description}</small>}</span>
        </label>)}
        <input type="text" placeholder={t.custom} aria-label={t.custom + ' · ' + question} value={answer.custom ?? ''}
          onChange={event => replace(index, {
            custom: event.target.value, ...(!multiSelect && event.target.value ? { selected: [] } : {}),
          })} />
        <label><input type="checkbox" data-skip={id} checked={!!answer.skipped}
          onChange={event => replace(index, { skipped: event.target.checked, custom: '', selected: [] })} />
          {t.skip}</label>
      </fieldset>;
    })}
    {failed && <p role="alert">{t.failed}</p>}
    <footer>
      {answers.length > 1 && <>
        <small role="status">{t.progress} {answered.filter(Boolean).length} / {answers.length}</small>
        {!complete && <button id="next-question" type="button" onClick={() => {
          const field = form.current?.querySelector('fieldset[data-reviewed=false]');
          field?.scrollIntoView({ block: 'center' });
          field?.querySelector('input')?.focus({ preventScroll: true });
        }}>{t.next}</button>}
      </>}
      <button id="reply-question" type="submit" className="primary-action"
        disabled={busy || !complete}>{t.reply}</button>
    </footer>
  </form>;
}
