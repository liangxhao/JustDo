import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';

import { QuestionWizard } from '@/features/cowork/components/questions/question-wizard';
import type { AnswerItem, QuestionBatch } from '@shared/protocol.js';
import './chrome-question-panel.css';

type WireQuestion = Omit<QuestionBatch['questions'][number], 'options'> & {
  options?: { id?: string; label: string; description?: string }[];
};
type PendingQuestion = {
  requestId: string;
  questions: WireQuestion[];
  expiresAt?: number;
  waitPolicy?: { mode: string; onTimeout?: string };
};
interface QuestionPanelOptions {
  respond(threadId: string, requestId: string, response: {
    behavior: 'submit' | 'cancel';
    answers?: AnswerItem[];
  }): Promise<unknown>;
  onError?(error: unknown): void;
}

function WaitNotice({ pending, zh }: { pending: PendingQuestion; zh: boolean }) {
  const [now, setNow] = useState(Date.now());
  const deadline = pending.waitPolicy?.mode === 'timeout' ? pending.expiresAt : undefined;
  useEffect(() => {
    if (deadline === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  if (deadline === undefined) return null;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const countdown = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' +
    String(seconds % 60).padStart(2, '0');
  const message = pending.waitPolicy?.onTimeout === 'use-defaults'
    ? (zh ? '超时后使用默认答案' : 'Uses default answers at timeout')
    : (zh ? '超时后由助手继续处理' : 'The assistant continues at timeout');
  return <p className="question-timeout">{message} · {countdown}</p>;
}

function validQuestion(question: PendingQuestion) {
  return typeof question?.requestId === 'string' && !!question.requestId &&
    question.requestId.length <= 256 && Array.isArray(question.questions) &&
    question.questions.length > 0 && question.questions.length <= 8 &&
    (question.expiresAt === undefined || Number.isFinite(question.expiresAt)) &&
    question.questions.every(item => typeof item?.id === 'string' &&
      typeof item.question === 'string' &&
      (item.options === undefined || (Array.isArray(item.options) &&
        item.options.every(option => typeof option?.label === 'string'))));
}

export function createQuestionPanel(element: HTMLElement, options: QuestionPanelOptions) {
  const root = createRoot(element);
  const zh = navigator.language.toLowerCase().startsWith('zh');
  let threadId = '';
  let questions: PendingQuestion[] = [];
  let suspended = false;
  let disposed = false;
  let generation = 0;

  function render() {
    if (disposed) return;
    const thread = threadId;
    const revision = generation;
    const visible = !suspended && questions.length > 0;
    element.classList.toggle('hidden', !visible);
    element.hidden = !visible;
    element.inert = !visible;
    flushSync(() => root.render(questions.map((pending, index) => (
      <QuestionWizard key={thread + '/' + pending.requestId}
        batch={{ id: pending.requestId, questions: pending.questions }}
        visible={visible && index === 0} disabled={!visible || index !== 0}
        language={zh ? 'zh' : 'en'} notice={<WaitNotice pending={pending} zh={zh} />}
        answer={async answers => {
          const current = () => !disposed && thread === threadId && revision === generation &&
            questions[0]?.requestId === pending.requestId;
          if (suspended || index !== 0 || !current()) throw new Error('Question is unavailable.');
          try {
            await options.respond(thread, pending.requestId, answers
              ? { behavior: 'submit', answers } : { behavior: 'cancel' });
            if (current()) {
              questions = questions.slice(1);
              queueMicrotask(render);
            }
          } catch (error) {
            if (current()) options.onError?.(error);
            throw error;
          }
        }} />
    ))));
  }

  return {
    setQuestions(thread: string, pending: PendingQuestion[]) {
      if (disposed) return;
      if (thread !== threadId) generation++;
      threadId = thread;
      const next = new Map<string, PendingQuestion>();
      for (const entry of (Array.isArray(pending) ? pending.slice(0, 16) : [])) {
        if (validQuestion(entry) && !next.has(entry.requestId)) next.set(entry.requestId, entry);
      }
      questions = [...next.values()];
      render();
    },
    setSuspended(value: boolean) {
      if (disposed || suspended === value) return;
      suspended = value;
      render();
    },
    get hasPending() { return questions.length > 0; },
    clear() {
      if (disposed) return;
      generation++;
      threadId = '';
      questions = [];
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.unmount();
    },
  };
}
