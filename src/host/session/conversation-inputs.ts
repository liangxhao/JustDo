import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { SessionSubtaskOutcome } from '../../shared/protocol.js';

import { attachmentReferences, userContent } from './attachments.js';
import { terminalSubtaskStatus } from './subtask-status.js';

const automaticSources = new Set<string>(['goal', 'schedule', 'subagent-settled']);

export function recordAutomaticInputs(event: SessionEvent, pending: Set<string>) {
  if (event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-turn') return;
  for (const message of event.data.inserted) {
    if (automaticSources.has(message.source.kind)) pending.add(message.id);
  }
}

export function isConversationInput(event: SessionEvent<'user/message'>, pending: Set<string>) {
  return event.data.source.kind === 'user' || pending.delete(event.data.id);
}

export function conversationContent(event: SessionEvent<'user/message'>, original?: readonly ContentBlock[], includeLocalFiles = true):
  ReturnType<typeof userContent> & { subtaskNotice?: SessionSubtaskOutcome; goalRound?: number } {
  if (event.data.source.kind === 'subagent-settled')
    return { text: event.data.source.summary, subtaskNotice: terminalSubtaskStatus(event.data.source.stopReason) };
  if (event.data.source.kind === 'goal') {
    // The round driver encodes the original objective as JSON on its own line.
    // Only decode native Goal inputs. Human messages can contain the same markup.
    const block = event.data.content[0];
    const encoded = block?.type === 'text'
      ? /^<goal_round>\nObjective: ("[^\n]*")\nRound: /u.exec(block.text)?.[1]
      : undefined;
    let text = '';
    if (encoded) {
      try {
        const objective: unknown = JSON.parse(encoded);
        if (typeof objective === 'string') text = objective;
      } catch { /* Keep the round marker when the native prompt cannot be decoded. */ }
    }
    return { text, goalRound: event.data.source.round };
  }
  const content = original ?? event.data.content;
  const input = userContent(content, attachmentReferences(event.data.source, content), includeLocalFiles);
  if (String(event.data.source.kind) !== 'schedule' || !input.text) return input;
  const prompts: string[] = [];
  for (const [, value] of input.text.matchAll(/^reminder_prompt_json: (".*")$/gmu)) {
    try {
      const prompt: unknown = JSON.parse(value);
      if (typeof prompt === 'string') prompts.push(prompt);
    } catch { /* The native message itself remains available for an unknown format. */ }
  }
  return prompts.length ? { ...input, text: prompts.join('\n\n') } : input;
}
