import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';

import type { SessionDiagnostics } from '../protocol.js';

export async function readSessionDiagnostics(ctx: Context, id: string) {
  const reader = await ctx.sessionPersistence.open(SessionId(id), 'read');
  try {
    const { events } = await reader.read();
    const summary: Omit<SessionDiagnostics, 'status' | 'permissionMode'> = { inputs: 0, replies: 0, toolCalls: 0 };
    let openTurn: number | undefined;
    for (const event of events) {
      switch (event.type) {
        case 'user/message':
          if (event.data.source.kind === 'user') summary.inputs++;
          break;
        case 'assistant/message': summary.replies++; break;
        case 'tool/call': summary.toolCalls++; break;
        case 'turn/start': openTurn = event.data.turn; break;
        case 'turn/end':
          if (event.data.turn === openTurn) {
            summary.lastTurn = { number: openTurn, time: event.time, result: event.data.reason.kind };
            openTurn = undefined;
          }
      }
    }
    return summary;
  } finally {
    await reader.close();
  }
}
