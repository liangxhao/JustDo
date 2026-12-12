import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isTeamDiscussionId, type TeamDiscussionExecution } from '../../contracts/discussionInput';

export interface DiscussionReceipt {
  roomId: string;
  discussionId: string;
  fingerprint: string;
  owner: string;
  state: 'running' | 'unknown' | 'completed' | 'failed' | 'cancelled';
  executions: TeamDiscussionExecution[];
  settledRunIds?: string[];
  cleanupComplete?: boolean;
  publicReferences?: { agentId: string; sessionId: string; entryId: string }[];
  outputEntryIds?: string[];
  interrupted?: boolean;
}

/** A marker classifies the room; it never grants execution or tool access. */
function hasManagedDiscussionRoom(directory: string, id: string): boolean {
  if (!isTeamDiscussionId(id)) throw new Error('teamDiscussionInvalidInput');
  try {
    const stat = lstatSync(path.join(directory, `${id}.json.managed`));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0) throw new Error('teamDiscussionExecutionConflict');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Native extension admission receipts contain identities, never message bodies. */
export class DiscussionLedger {
  readonly owner = randomUUID();
  private directoryReady = false;
  private readonly managedRooms = new Set<string>();

  constructor(
    private readonly directory: string,
    private readonly preserveInterrupted = false,
    private readonly onWrite?: (receipt: DiscussionReceipt) => Promise<void> | undefined,
  ) {}

  private prepareDirectory(): void {
    if (this.directoryReady) return;
    mkdirSync(this.directory, { recursive: true });
    this.directoryReady = true;
  }
  private file(id: string): string {
    if (!isTeamDiscussionId(id)) throw new Error('teamDiscussionInvalidInput');
    return path.join(this.directory, `${id}.json`);
  }
  closeRoom(id: string): void {
    const target = `${this.file(id)}.closed`;
    this.prepareDirectory();
    writeFileSync(target, '', { mode: 0o600 });
  }
  isRoomClosed(id: string): boolean {
    return existsSync(`${this.file(id)}.closed`);
  }
  /** Monotonic guard marker only; selection and preparation remain owned by Main. */
  markManagedRoom(id: string): void {
    const target = `${this.file(id)}.managed`;
    this.prepareDirectory();
    writeFileSync(target, '', { mode: 0o600 });
    this.managedRooms.add(id);
  }
  isManagedRoom(id: string): boolean {
    const marked = hasManagedDiscussionRoom(this.directory, id);
    if (!marked && this.managedRooms.has(id)) throw new Error('teamDiscussionExecutionConflict');
    if (marked) this.managedRooms.add(id);
    return marked;
  }
  read(id: string, recoverPreviousOwner = true): DiscussionReceipt | undefined {
    return this.readReceipt(id, recoverPreviousOwner, true);
  }
  snapshot(id: string): DiscussionReceipt | undefined {
    return this.readReceipt(id, true, false);
  }
  private readReceipt(
    id: string,
    recoverPreviousOwner: boolean,
    persistRecovery: boolean,
  ): DiscussionReceipt | undefined {
    let text: string;
    try {
      text = readFileSync(this.file(id), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const receipt = JSON.parse(text) as DiscussionReceipt;
    if (
      receipt.discussionId !== id ||
      !isTeamDiscussionId(receipt.roomId) ||
      !Array.isArray(receipt.executions)
    )
      throw new Error('teamDiscussionExecutionConflict');
    // A previous service instance cannot resume execution. Its admission stays
    // consumed; reconnect never turns it into a second native model invocation.
    const unsupportedTerminal =
      ['completed', 'failed', 'cancelled'].includes(receipt.state) &&
      receipt.fingerprint !== 'cancelled-before-admission' &&
      (receipt.cleanupComplete !== true ||
        receipt.executions.some(
          execution =>
            !receipt.settledRunIds?.includes(execution.runId) ||
            !['completed', 'failed', 'cancelled'].includes(execution.outcome ?? ''),
        ));
    if (
      recoverPreviousOwner &&
      ((receipt.owner !== this.owner && receipt.state === 'running') || unsupportedTerminal)
    ) {
      if (this.preserveInterrupted) receipt.interrupted = true;
      // Losing the dispatcher owner proves neither native settlement nor tool
      // cleanup. Preserve the exact admission and every unresolved execution.
      receipt.state = 'unknown';
      if (persistRecovery) this.writeLocal(receipt);
    }
    return receipt;
  }
  writeLocal(receipt: DiscussionReceipt): void {
    const target = this.file(receipt.discussionId);
    this.prepareDirectory();
    const temporary = `${target}.${this.owner}.tmp`;
    writeFileSync(temporary, JSON.stringify(receipt), { mode: 0o600 });
    renameSync(temporary, target);
  }
  write(receipt: DiscussionReceipt): Promise<void> | undefined {
    this.writeLocal(receipt);
    // A native acceptance callback can arrive just as the generic writer retires.
    // Keep its exact local cancellation locator even when publication fails;
    // the error still prevents callers from continuing or replaying admission.
    if (receipt.owner === this.owner) return this.onWrite?.(receipt);
  }
}
