import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

import type { LocalFileUpload } from '../../shared/protocol.js';
import { mountAttachmentReader } from '../execution/attachment-reader.js';
import { attachmentReferences } from './attachments.js';

const authorizedFiles = new WeakMap<Agent, Map<string, LocalFileUpload>>();

export function enableAttachmentReader(agent: Agent) {
  if (authorizedFiles.has(agent)) return;
  const files = new Map<string, LocalFileUpload>();
  mountAttachmentReader(agent, id => files.get(id));
  authorizedFiles.set(agent, files);
}

export function authorizeMessageAttachments(agent: Agent, event: SessionEvent) {
  if (event.type !== 'user/message' || event.surfaceOp !== 'append') return;
  const references = attachmentReferences(event.data.source, event.data.content);
  if (!references.length) return;
  enableAttachmentReader(agent);
  const files = authorizedFiles.get(agent)!;
  for (const { id, file } of references) files.set(id, file);
}
