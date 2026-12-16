import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { isConversationInput, recordAutomaticInputs } from './conversation-inputs.js';

type Sequence = SessionEvent['seq'];
type EditPoint = { messageId: string; at?: Sequence };
type Turn = { number: number; input?: string; latest?: string; finalAnswer?: boolean; step?: number; valid: boolean };

// Cut at native turn boundaries. The event before a user message can still
// contain the request queued for that turn, or an open step.
export function historyPoints(events: readonly SessionEvent[]) {
  const replies = new Map<string, Sequence>();
  const inbox = new Map<string, number>();
  const automaticInputs = new Set<string>();
  const empty = () => {
    for (const count of inbox.values()) if (count !== 0) return false;
    return true;
  };
  let current: Turn | undefined;
  let past: Sequence | undefined;
  let previousSettled = false;
  let canEditPast = true;
  let edit: EditPoint | undefined;
  let lastInput: SessionEvent<'user/message'> | undefined;
  let awaitingTurn = false;
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') {
      recordAutomaticInputs(event, automaticInputs);
      const { target, inserted, removedCount } = event.data;
      inbox.set(target, (inbox.get(target) ?? 0) + inserted.length - (removedCount ?? 0));
      if (!current) {
        if (inserted.length) awaitingTurn = true;
        if (event.data.outcome === 'canceled' && empty()) {
          // An interrupted turn can return a guide that is removed after its terminal.
          awaitingTurn = false;
          canEditPast ||= previousSettled;
        }
      }
    } else if (event.type === 'turn/start') {
      if (current) return;
      current = { number: event.data.turn, valid: true };
      awaitingTurn = false;
      edit = undefined;
    } else if (event.type === 'step/start' && current) {
      current.valid &&= current.number === event.data.turn && current.step === undefined;
      current.step = event.data.step;
    } else if (event.type === 'step/end' && current) {
      current.valid &&= current.number === event.data.turn && current.step === event.data.step;
      current.step = undefined;
    } else if (event.type === 'user/message') {
      if (isConversationInput(event, automaticInputs)) lastInput = event;
      if (current && event.data.source.kind === 'user') {
        current.input ??= event.data.id;
        current.latest = event.data.id;
        current.finalAnswer = false;
      }
    } else if (event.type === 'assistant/message' && current?.number === event.data.turn) {
      const { content } = event.data.message;
      current.finalAnswer = !event.data.interrupted && content.some(block => block.type === 'text' && !!block.text.trim()) &&
        !content.some(block => block.type === 'tool-call');
    } else if (event.type === 'turn/end') {
      if (current?.number !== event.data.turn) return;
      const settled = current.valid && current.step === undefined;
      if (current.input) {
        edit = settled && canEditPast && current.input === current.latest ? { messageId: current.input, at: past } : undefined;
        if (settled && empty() && current.latest && current.finalAnswer && event.data.reason.kind === 'completed')
          replies.set(current.latest, event.seq);
      }
      previousSettled = settled;
      canEditPast = previousSettled && empty();
      past = event.seq;
      current = undefined;
    }
    if (!current && !awaitingTurn && canEditPast && empty()) past = event.seq;
  }
  if (current || awaitingTurn || !empty()) return;
  return { replies, edit: edit && edit.messageId === lastInput?.data.id ? { ...edit, input: lastInput } : undefined };
}
