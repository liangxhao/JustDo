import type { SessionExportHistoryInfo, SessionExportHistoryPage } from './history';
import {
  createJsonExportMetadata,
  type JsonExportOptions,
  toOpenAiExportMessages,
  toRawExportMessages,
} from './jsonDocument';
import { projectSessionExportMessage } from './messages';
import { type ExportRange, type ExportSpool, writeStagedExportFile } from './spool';

type Page = { messages?: ExportRange; raw?: ExportRange };

const indented = (value: unknown, spaces: number) => {
  const prefix = ' '.repeat(spaces);
  return prefix + JSON.stringify(value, null, 2).replaceAll('\n', `\n${prefix}`);
};

const fields = (value: Record<string, unknown>, indent: number) =>
  Object.entries(value)
    .map(([key, item]) => `${' '.repeat(indent)}${JSON.stringify(key)}: ${indented(item, indent).trimStart()}`)
    .join(',\n');

async function* exportArrayEntries(
  spool: ExportSpool,
  pages: Page[],
  key: keyof Page,
  indent: number,
) {
  let separator = '\n';
  for (let index = pages.length - 1; index >= 0; index--) {
    const range = pages[index][key];
    if (!range) continue;
    yield separator;
    separator = ',\n';
    yield* spool.read(range);
  }
  if (separator === ',\n') yield `\n${' '.repeat(indent)}`;
}

async function* exportJson(
  spool: ExportSpool,
  pages: Page[],
  options: JsonExportOptions,
) {
  const { header, metadata, rawMetadata } = createJsonExportMetadata(options);
  yield `{\n${fields(header, 2)},\n  "messages": [`;
  yield* exportArrayEntries(spool, pages, 'messages', 2);
  yield `],\n  "metadata": ${indented(metadata, 2).trimStart()},\n`;
  if (rawMetadata) {
    yield `  "extensions": {\n    "justdo": {\n${fields(rawMetadata, 6)},\n      "messages": [`;
    yield* exportArrayEntries(spool, pages, 'raw', 6);
    yield ']\n    }\n  },\n';
  }
  yield `  "scope": "main",\n  "exportedAt": ${JSON.stringify(header.exported_at)}\n}\n`;
}

/** Page bodies are kept in private staging for this operation only. */
export async function writeSessionExportFile(options: {
  destination: string;
  document: Omit<JsonExportOptions, 'runtimeSessionId'>;
  readHistory: (onPage: SessionExportHistoryPage) => Promise<SessionExportHistoryInfo>;
  assertCurrent: () => void;
  signal: AbortSignal;
}): Promise<void> {
  const { destination, document, readHistory, assertCurrent, signal } = options;
  await writeStagedExportFile({ destination, assertCurrent, signal }, async spool => {
    const pages: Page[] = [];
    const stage = async (rows: readonly unknown[], indent: number) => {
      if (!rows.length) return;
      return spool.append(rows.map(row => indented(row, indent)).join(',\n'));
    };
    const { runtimeSessionId, model } = await readHistory(async messages => {
      signal.throwIfAborted();
      const projected = messages.map(projectSessionExportMessage);
      pages.push({
        messages: await stage(toOpenAiExportMessages(projected), 4),
        raw: document.includeRawData ? await stage(toRawExportMessages(projected), 8) : undefined,
      });
    });
    return exportJson(spool, pages, { ...document, model: model ?? document.model, runtimeSessionId });
  });
}
