import { markdownParseLimit } from '@shared/markdown/streaming.js';
import type { SessionView } from '@shared/protocol.js';

import { relativeFile } from '../../chat/file-links';
import { chatMarkdown } from '../../chat/markdown-render';
import { messageReferencePath } from '../../chat/message-references';

export type SummaryFileTab = 'sources' | 'deliverables';
export type SummaryFile =
  | { name: string; path: string; label?: string }
  | { name: string; messageId: string | number; index: number };

export function summaryFiles(tab: SummaryFileTab, messages: SessionView['messages'], workspace?: string) {
  const files: SummaryFile[] = [];
  const paths = new Set<string>();
  function addPath(path: string, label?: string) {
    if (paths.has(path)) return;
    paths.add(path);
    files.push({ name: path.split('/').at(-1)!, path, label });
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (tab === 'sources') {
      if (message.role !== 'user') continue;
      message.attachments?.forEach((file, index) => files.push({ name: file.name, messageId: message.id, index }));
      if (!workspace || message.text.length > markdownParseLimit || !message.text.includes('@')) continue;
      const tokens = chatMarkdown.parse(message.text, { workspace, references: [], allowDetails: true });
      for (const token of tokens) {
        for (const inline of token.children ?? []) {
          const path = messageReferencePath(inline);
          if (path) addPath(path);
        }
      }
    } else {
      if (message.browserScreenshot) {
        const { file, seq } = message.browserScreenshot;
        files.push({ name: file.name, messageId: seq, index: 0 });
      }
      for (const file of message.delivery?.files ?? []) {
        if (file.kind !== 'file') continue;
        const path = relativeFile(workspace, file.path, false);
        if (path) addPath(path, file.label);
      }
    }
  }
  return files;
}
