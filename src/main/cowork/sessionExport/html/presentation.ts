import type { AppPluginSnapshot } from '../../../../../plugins/sdk/app-plugin-sdk/contracts';
import { SessionExportHistoryError } from '../history';
import { createSessionExportHistoryRenderer } from './renderer';

const PRESENTATION_BATCH_CHARS = 512 * 1024;

function readEntries(snapshots: readonly AppPluginSnapshot[]) {
  return snapshots
    .flatMap(({ installed, hash, presentationEntry }) =>
      installed && presentationEntry ? [{ hash, entry: presentationEntry }] : [],
    )
    .sort((left, right) => left.entry.localeCompare(right.entry));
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
  const renderer = presentations.length ? createSessionExportHistoryRenderer({
    applicationUrl: options.applicationUrl,
    signal: options.signal,
    assertCurrent: options.assertCurrent,
    presentations,
  }) : undefined;

  return {
    assertCurrent,
    close: () => renderer?.close(),
    async filterPage(messages: readonly unknown[]): Promise<readonly unknown[]> {
      if (!renderer) return messages;
      const visible: unknown[] = [];
      const batch: { row: unknown; json: string }[] = [];
      let chars = 2;
      const flush = async () => {
        const hidden = await renderer.hiddenMessages(`[${batch.map(item => item.json).join(',')}]`);
        if (hidden.length !== batch.length) throw new Error('Incomplete history presentation result');
        for (const [index, { row }] of batch.entries()) {
          if (!hidden[index]) visible.push(row);
        }
        batch.length = 0;
        chars = 2;
      };
      for (const row of messages) {
        const json = JSON.stringify(row) ?? 'null';
        if (batch.length && chars + json.length >= PRESENTATION_BATCH_CHARS) await flush();
        batch.push({ row, json });
        chars += json.length + 1;
      }
      if (batch.length) await flush();
      return visible;
    },
  };
}
