import type { AnswerItem } from '../../shared/protocol.js';
import type { AppServerPeer } from '../clients/appServer/binding.js';
import { requiredString } from '../clients/appServer/input.js';
import { invalidParams, optionalString } from '../clients/appServer/protocol/appServerPagination.js';
import { isAppServerRecord, type AppServerOperation } from '../clients/appServer/protocol/appServerProtocol.js';

export function chromeQuestions(peer: AppServerPeer): Record<string, AppServerOperation> {
  function requireSubscription(sessionId: string) {
    if (!peer.isSubscribed(sessionId)) invalidParams('Subscribe to the conversation before accessing its questions.');
  }
  return {
    'chrome/questions/list': async params => {
      const sessionId = requiredString(params, 'threadId');
      requireSubscription(sessionId);
      const { view } = await peer.request({ kind: 'read', sessionId });
      requireSubscription(sessionId);
      const question = view?.question;
      return { questions: question ? [{ requestId: question.id, waitPolicy: { mode: 'required' }, questions: question.questions }] : [] };
    },
    'chrome/questions/respond': async params => {
      const sessionId = requiredString(params, 'threadId');
      const questionId = requiredString(params, 'requestId');
      requireSubscription(sessionId);
      const { view } = await peer.request({ kind: 'read', sessionId });
      requireSubscription(sessionId);
      if (!view?.runId || view.question?.id !== questionId) invalidParams('The question is unavailable.');
      if (params.behavior !== 'submit' && params.behavior !== 'cancel') invalidParams('Invalid question response.');
      let answers: AnswerItem[] | null = null;
      if (params.behavior === 'submit') {
        const raw = params.answers;
        if (!Array.isArray(raw) || raw.length > 8) invalidParams('Invalid answers.');
        answers = raw.map(answer => {
          if (!isAppServerRecord(answer) || !Array.isArray(answer.selected) || answer.selected.length > 16 ||
              answer.selected.some(value => typeof value !== 'string' || value.length > 2048)) invalidParams('Invalid answer.');
          const custom = optionalString(answer, 'custom');
          if (custom && custom.length > 8192) invalidParams('The answer is too long.');
          return { id: requiredString(answer, 'id'), selected: answer.selected as string[],
            ...(custom !== undefined && { custom }), ...(answer.skipped === true && { skipped: true }) };
        });
      }
      await peer.request({ kind: 'answer', sessionId, runId: view.runId, questionId, answers });
      return {};
    },
  };
}
