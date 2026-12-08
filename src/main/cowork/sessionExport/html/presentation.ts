import type { AppPluginSnapshot } from '../../../../../plugins/sdk/app-plugin-sdk/contracts';
import { SessionExportHistoryError } from '../history';
import {
  isSessionExportAppReferenceCandidate,
  markSessionExportAppReference,
  type SessionExportAppReferenceScope,
  stripSessionExportAppReference,
} from './appReference';
import { createSessionExportHistoryRenderer } from './renderer';

const PRESENTATION_BATCH_CHARS = 512 * 1024;

function readEntries(snapshots: readonly AppPluginSnapshot[]) {
  return snapshots
    .flatMap(({ installed, hash, presentationEntry }) =>
      installed && presentationEntry ? [{ hash, entry: presentationEntry }] : [],
    )
    .sort((left, right) => left.entry.localeCompare(right.entry));
}

async function visitPresentationBatches<T>(
  values: readonly T[],
  readRow: (value: T) => unknown,
  visit: (batch: readonly T[], serialized: string) => Promise<void>,
): Promise<void> {
  const batch: T[] = [];
  const json: string[] = [];
  let chars = 2;
  const flush = async () => {
    await visit(batch, `[${json.join(',')}]`);
    batch.length = 0;
    json.length = 0;
    chars = 2;
  };
  for (const value of values) {
    const serialized = JSON.stringify(readRow(value)) ?? 'null';
    if (batch.length && chars + serialized.length >= PRESENTATION_BATCH_CHARS) await flush();
    batch.push(value);
    json.push(serialized);
    chars += serialized.length + 1;
  }
  if (batch.length) await flush();
}

/** Apply the main-chat visibility rules before private HTML staging and reset scanning. */
export function createSessionExportPresentationFilter(options: {
  applicationUrl: string | undefined;
  signal: AbortSignal;
  assertCurrent: () => void;
  getAppPluginSnapshots: () => readonly AppPluginSnapshot[];
}) {
  const { getAppPluginSnapshots } = options;
  const presentations = readEntries(getAppPluginSnapshots());
  const identity = JSON.stringify(presentations);
  const assertCurrent = () => {
    if (JSON.stringify(readEntries(getAppPluginSnapshots())) !== identity)
      throw new SessionExportHistoryError('history_changed');
  };
  let renderer: ReturnType<typeof createSessionExportHistoryRenderer> | undefined;
  const getRenderer = () => renderer ??= createSessionExportHistoryRenderer({
    applicationUrl: options.applicationUrl,
    signal: options.signal,
    assertCurrent: options.assertCurrent,
    presentations,
  });

  return {
    assertCurrent,
    close: () => renderer?.close(),
    async filterPage(
      messages: readonly unknown[],
      scope?: SessionExportAppReferenceScope,
    ): Promise<readonly unknown[]> {
      const admitted = messages.map(stripSessionExportAppReference);
      const visible: unknown[] = presentations.length ? [] : admitted;
      if (presentations.length) {
        await visitPresentationBatches(admitted, row => row, async (batch, serialized) => {
          const hidden = await getRenderer().hiddenMessages(serialized);
          if (hidden.length !== batch.length) throw new Error('Incomplete history presentation result');
          for (const [index, row] of batch.entries()) {
            if (!hidden[index]) visible.push(row);
          }
        });
      }
      if (!scope?.sessionKey || !scope.sessionId) return visible;
      const candidates = visible.flatMap((row, index) =>
        isSessionExportAppReferenceCandidate(row) ? [{ row, index }] : [],
      );
      await visitPresentationBatches(candidates, ({ row }) => row, async (batch, serialized) => {
        const projected = await getRenderer().appReferences(serialized, scope);
        if (projected?.length !== batch.length) return;
        for (const [position, { row, index }] of batch.entries()) {
          const reference = projected[position];
          if (reference) visible[index] = markSessionExportAppReference(row, reference);
        }
      });
      return visible;
    },
  };
}
