import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, QuestionMarkCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { AnswerItem, QuestionBatch } from '@shared/protocol.js';
import { PRODUCT_NAME } from '@shared/productMetadata';
import { QuestionWindow } from './question-window';
import './questions.css';

const labels = {
  zh: {
    wizard: '需要回应', title: '请选择', detail: PRODUCT_NAME + ' 需要你做出选择',
    single: '（单选）', multiple: '（多选）', other: '其他', answer: '请输入自定义答案…',
    close: '关闭', cancel: '取消请求', submit: '提交', submitSelection: '提交当前选择',
    previous: '上一个', next: '下一个', skip: '跳过', skipped: '已跳过', progress: '答题进度',
    step: (number: number) => '问题 ' + number, required: '请选择或输入答案',
    failed: '无法提交回应，请重试。', cancelFailed: '无法取消当前请求，请重试。',
  },
  en: {
    wizard: 'Response Needed', title: 'Please Choose', detail: PRODUCT_NAME + ' needs your input',
    single: '(Single choice)', multiple: '(Multiple choice)', other: 'Other', answer: 'Enter custom answer…',
    close: 'Close', cancel: 'Cancel request', submit: 'Submit', submitSelection: 'Submit selection',
    previous: 'Previous', next: 'Next', skip: 'Skip', skipped: 'Skipped', progress: 'Question progress',
    step: (number: number) => 'Question ' + number, required: 'Please select or enter an answer',
    failed: 'Unable to submit your response. Please try again.', cancelFailed: 'Unable to cancel the request. Please try again.',
  },
};

type Draft = AnswerItem & { other: boolean };

function reviewed(answer: Draft) {
  return !!(answer.skipped || (answer.other ? answer.custom?.trim() : answer.selected.length));
}

interface QuestionWizardProps {
  batch: QuestionBatch;
  sourceLabel?: string;
  visible: boolean;
  disabled: boolean;
  language: keyof typeof labels;
  notice?: ReactNode;
  renderDetail?(detail: string): ReactNode;
  answer(answers: AnswerItem[] | null): Promise<unknown>;
}

export function QuestionWizard({ batch, sourceLabel, visible, disabled, language, notice, renderDetail, answer }: QuestionWizardProps) {
  const t = labels[language];
  const form = useRef<HTMLFormElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const custom = useRef<HTMLTextAreaElement>(null);
  const advance = useRef<number>();
  const submitting = useRef(false);
  const [answers, update] = useState<Draft[]>(() => batch.questions.map(question => ({
    id: question.id, selected: [], other: !question.options?.length,
  })));
  const [step, setStep] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<'failed' | 'cancelFailed'>();
  const current = batch.questions[step];
  const draft = answers[step];
  const wizard = answers.length > 1;
  const last = step === answers.length - 1;
  const busy = sending || disabled;
  const complete = answers.every(reviewed);
  const options = current?.options ?? [];
  const clearAdvance = useCallback(() => {
    window.clearTimeout(advance.current);
    advance.current = undefined;
  }, []);

  useEffect(() => clearAdvance, [visible, disabled, clearAdvance]);
  useLayoutEffect(() => {
    if (!visible || !form.current) return;
    if (content.current) content.current.scrollTop = 0;
    const target = form.current.querySelector<HTMLElement>('.question-custom:enabled') ??
      form.current.querySelector<HTMLInputElement>('.question-option input:checked:enabled') ??
      form.current.querySelector<HTMLInputElement>('.question-option input:enabled');
    if (target) (target.closest('.question-option') ?? target).scrollIntoView({ block: 'nearest' });
    (target ?? form.current).focus({ preventScroll: true });
  }, [visible, step]);

  if (!current || !draft) return null;
  const multi = !!current.multiSelect;
  const heading = wizard ? t.wizard : current.header?.trim() || t.title;
  const inputType = multi ? 'checkbox' : 'radio';
  const group = 'question-choice-' + batch.id;
  const questionId = group + '-title';

  function go(next: number) {
    clearAdvance();
    setStep(next);
  }

  function change(patch: Partial<Draft>) {
    clearAdvance();
    setError(undefined);
    update(previous => previous.map((item, index) => index === step ? { ...item, skipped: false, ...patch } : item));
  }

  function choose(label: string) {
    if (multi) {
      const selected = draft.selected.includes(label)
        ? draft.selected.filter(item => item !== label) : [...draft.selected, label];
      change({ selected });
      return;
    }
    change({ selected: [label], other: false, custom: '' });
    if (!last) {
      advance.current = window.setTimeout(() => {
        advance.current = undefined;
        setStep(previous => previous === step ? previous + 1 : previous);
      }, 150);
    }
  }

  function toggleOther(checked: boolean) {
    change({ other: checked, ...(!multi ? { selected: [] } : {}) });
    if (checked) requestAnimationFrame(() => {
      const input = custom.current;
      if (!input?.checkVisibility() || input.matches(':disabled')) return;
      input.scrollIntoView({ block: 'nearest' });
      input.focus({ preventScroll: true });
    });
  }

  async function respond(cancel: boolean) {
    if (!visible || busy || submitting.current || (!cancel && !complete)) return;
    submitting.current = true;
    clearAdvance();
    setError(undefined);
    setSending(true);
    try {
      await answer(cancel ? null : answers.map(({ id, selected, skipped, other, custom: text }) => ({
        id, selected, skipped, custom: other ? text?.trim() || undefined : undefined,
      })));
    } catch {
      submitting.current = false;
      setSending(false);
      setError(cancel ? 'cancelFailed' : 'failed');
    }
  }

  return <QuestionWindow visible={visible} multiple={wizard}>
    <form id="pending-question" ref={form} className="question-dialog" role="dialog" aria-labelledby="question-dialog-title"
      aria-busy={sending} tabIndex={-1} data-wizard={wizard} onKeyDown={event => event.stopPropagation()} onSubmit={event => {
        event.preventDefault();
        void respond(false);
      }}>
      {sourceLabel && <p className="question-source" title={sourceLabel}>{sourceLabel}</p>}
      <header className="question-dialog-header" data-question-drag-handle>
        {!wizard && <span className="question-heading-icon" aria-hidden="true"><QuestionMarkCircleIcon /></span>}
        <div className="question-heading-copy">
          <h2 id="question-dialog-title" title={heading}>{heading}</h2>
          {!wizard && <p>{t.detail}</p>}
        </div>
        <button type="button" className="question-close" aria-label={t.close} title={t.close} disabled={busy}
          onClick={() => void respond(true)}><XMarkIcon aria-hidden="true" /></button>
      </header>
      {notice}
      {wizard && <div className="question-progress" role="progressbar" aria-label={t.progress}
        aria-valuemin={0} aria-valuemax={answers.length} aria-valuenow={step + 1}>
        <span style={{ width: (step + 1) / answers.length * 100 + '%' }} />
      </div>}
      <div ref={content} className="question-dialog-content">
        {batch.planReview && current.detail && renderDetail?.(current.detail)}
        <fieldset className="question-step" key={current.id} disabled={busy}
          aria-labelledby={questionId} data-reviewed={reviewed(draft)}>
          <div className="question-step-header">
            <div className="question-step-title">
              {wizard && current.header && <span className="question-step-label">{current.header}</span>}
              <h3 id={questionId}>{current.question}{!!options.length && <small>{multi ? t.multiple : t.single}</small>}</h3>
            </div>
            {wizard && <nav className="question-step-nav" aria-label={t.progress}>
              {step > 0 && <button type="button" className="question-arrow" aria-label={t.previous} title={t.previous}
                onClick={() => go(step - 1)}><ChevronLeftIcon aria-hidden="true" /></button>}
              <div className="question-dots">
                {batch.questions.map((question, index) => <button key={question.id} type="button" className="question-dot"
                  aria-label={t.step(index + 1)} title={question.question} aria-current={step === index ? 'step' : undefined}
                  data-reviewed={reviewed(answers[index])} onClick={() => go(index)}>
                  {step !== index && reviewed(answers[index]) ? <CheckIcon aria-hidden="true" /> : index + 1}
                </button>)}
              </div>
              {!last && !multi && <button type="button" className="question-arrow" id="next-question" aria-label={t.next} title={t.next}
                onClick={() => go(step + 1)}><ChevronRightIcon aria-hidden="true" /></button>}
            </nav>}
          </div>
          {!!options.length && <div className="question-choices" role={multi ? 'group' : 'radiogroup'} aria-labelledby={questionId}>
            {options.map(({ label, description }, index) => <label key={index} className="question-option">
              <input type={inputType} name={group} value={label} checked={draft.selected.includes(label)}
                onChange={() => choose(label)} />
              <span className="question-option-mark" aria-hidden="true">{multi && <CheckIcon />}</span>
              <span className="question-option-copy"><strong>{label}</strong>{description && <small>{description}</small>}</span>
            </label>)}
            <label className="question-option question-other">
              <input type={inputType} name={group} checked={draft.other} onChange={event => toggleOther(event.target.checked)} />
              <span className="question-option-mark" aria-hidden="true">{multi && <CheckIcon />}</span>
              <span className="question-option-copy"><strong>{t.other}</strong></span>
            </label>
          </div>}
          {(draft.other || wizard) && <div className="question-extra">
            {draft.other && <textarea ref={custom} className="question-custom" rows={3}
              placeholder={t.answer} aria-label={t.answer} value={draft.custom ?? ''}
              onChange={event => change({ custom: event.target.value })} />}
            {wizard && <button type="button" className="question-skip" aria-pressed={!!draft.skipped} data-skip={current.id}
              onClick={() => {
                change({ skipped: true, selected: [], custom: '', other: !options.length });
                if (!last) go(step + 1);
              }}>{draft.skipped ? t.skipped : t.skip}</button>}
            {wizard && !last && multi && reviewed(draft) && !draft.skipped && (
              <button type="button" className="question-next" id="next-question" onClick={() => go(step + 1)}>
                {t.next}<ChevronRightIcon aria-hidden="true" />
              </button>
            )}
          </div>}
        </fieldset>
      </div>
      {error && <p className="question-error" role="alert">{t[error]}</p>}
      <footer className="question-dialog-footer">
        <button type="button" className="question-cancel" onClick={() => void respond(true)} disabled={busy}>{t.cancel}</button>
        <button type="submit" id="reply-question" className="question-submit" disabled={busy || !complete}
          title={complete ? undefined : t.required}>{wizard ? t.submit : t.submitSelection}</button>
      </footer>
    </form>
  </QuestionWindow>;
}
