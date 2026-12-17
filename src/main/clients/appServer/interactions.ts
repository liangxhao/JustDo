import type { ExternalConversationEvent } from '../../../shared/external-conversations.js';
import { optionalRecord } from './input.js';
import { AppServerRequestMethod, isAppServerRecord } from './protocol/appServerProtocol.js';
import type { AppServerPeer } from './binding.js';

export class PeerApprovals {
  private readonly pending = new Map<string, { id: string; controller: AbortController }>();
  private readonly commandGrants = new Map<string, Set<string>>();

  constructor(private readonly peer: AppServerPeer) {}

  clearPending(sessionId: string) {
    this.pending.get(sessionId)?.controller.abort();
    this.pending.delete(sessionId);
  }

  revoke(sessionId: string) {
    this.clearPending(sessionId);
    this.commandGrants.delete(sessionId);
  }

  close() {
    for (const sessionId of this.pending.keys()) this.clearPending(sessionId);
    this.commandGrants.clear();
  }

  async present(event: ExternalConversationEvent) {
    const { sessionId, runId, clientTurnId, view } = event;
    const approval = view.approval;
    if (!approval || event.executionSettled) {
      this.clearPending(sessionId);
      return;
    }
    const { context, clientId } = this.peer;
    if (event.clientId !== clientId || !this.peer.isSubscribed(sessionId) || !context.request) return;
    if (this.pending.get(sessionId)?.id === approval.id) return;
    this.clearPending(sessionId);
    const controller = new AbortController();
    const entry = { id: approval.id, controller };
    this.pending.set(sessionId, entry);
    const original = { threadId: sessionId, turnId: clientTurnId, itemId: approval.id };
    const command = approval.kind === 'command';
    const enabled = command || context.isExperimentalApiEnabled?.();
    const isCurrent = () => this.pending.get(sessionId) === entry && this.peer.isSubscribed(sessionId) &&
      !context.isClosed() && !controller.signal.aborted;
    const fingerprint = command && event.source === 'chrome' && !approval.background &&
      context.getClientName?.() === 'chrome-extension-sidepanel' && context.isExperimentalApiEnabled?.() &&
      /^[a-f0-9]{64}$/u.test(approval.commandFingerprint ?? '') ? approval.commandFingerprint : undefined;
    let grants = this.commandGrants.get(sessionId);
    if (fingerprint && !grants) {
      grants = new Set();
      this.commandGrants.set(sessionId, grants);
    }
    let allow = false;
    let cancel = false;
    let allowSession = false;
    if (fingerprint && grants?.has(fingerprint)) allow = true;
    else if (enabled) {
      try {
        const prompt = command ? {
          ...original, kind: 'command', command: approval.content, cwd: approval.path,
          availableDecisions: ['accept', ...(fingerprint ? ['acceptForSession'] : []), 'decline', 'cancel'],
        } : {
          ...original, questions: [{ id: 'approval', header: 'Approval', question: approval.content.slice(0, 16000) || approval.path,
            options: [{ label: 'Allow once', description: '' }, { label: 'Decline', description: '' }] }],
        };
        const result = await context.request(command ? AppServerRequestMethod.CommandExecutionApproval :
          AppServerRequestMethod.ToolUserInput, prompt, { signal: controller.signal });
        const answer = isAppServerRecord(result) ? result : {};
        const labels = command ? [] : optionalRecord(optionalRecord(answer, 'answers'), 'approval').answers;
        allowSession = Boolean(fingerprint && answer.decision === 'acceptForSession');
        allow = command ? answer.decision === 'accept' || allowSession : Array.isArray(labels) && labels.includes('Allow once');
        cancel = command && answer.decision === 'cancel';
      } catch {
        // An expired or malformed response grants nothing.
      }
    }
    if (!isCurrent()) return;
    await this.peer.request({ kind: 'approve', sessionId, runId, id: approval.id, allow });
    if (allowSession && fingerprint && grants && this.commandGrants.get(sessionId) === grants &&
        this.peer.isSubscribed(sessionId) && !context.isClosed()) {
      if (grants.size >= 64) grants.delete(grants.values().next().value!);
      grants.add(fingerprint);
    }
    if (cancel) {
      this.revoke(sessionId);
      await this.peer.request({ kind: 'stop', sessionId, runId });
    }
  }
}
