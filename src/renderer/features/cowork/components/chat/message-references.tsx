import { type ReactNode, useContext } from 'react';
import { browserRecordingReference } from '@shared/browser/recording-reference.js';

import { parseReference, type Reference } from '../composer/references';
import { FileScope, relativeFile } from './file-links';

export function MessageReferences({ text, onOpen }: { text: string; onOpen?: (reference: Reference) => void }) {
  const workspace = useContext(FileScope);
  const pattern = /@\[((?:\\.|[^\\\]])+)\]\(dsh-(session|skill|plugin):([^\s)]+)\)|(?<!\S)@(?:"([^"\r\n]+)"|([^@"\s()[\]]+))|\[([^\]\r\n]+)\]\(\.\/(\.agent-tasks\/browser-recordings\/[^\s)]+)\)/gu;
  const content: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const parsed = match[2] ? parseReference(match[1], match[2], match[3]) : undefined;
    const path = parsed ? undefined : relativeFile(workspace, match[4] ?? match[5] ?? '', false);
    const recording = match[7] && browserRecordingReference(match[7]);
    content.push(text.slice(start, match.index));
    if (parsed && onOpen) {
      content.push(<button key={match.index} type="button" className="chat-reference" title={parsed.id}
        onClick={() => onOpen(parsed)}>@{parsed.label}</button>);
    } else if (parsed) {
      content.push(<span key={match.index} className="chat-reference" title={parsed.id}>@{parsed.label}</span>);
    } else if (recording) {
      content.push(<button key={match.index} type="button" className="chat-reference" data-file-path={recording.path}
        title={recording.path}>{match[6]}</button>);
    } else if (path) {
      content.push(<button key={match.index} type="button" className="chat-reference" data-file-path={path} title={path}>@{path}</button>);
    } else content.push(match[0]);
    start = match.index + match[0].length;
  }
  content.push(text.slice(start));
  return <>{content}</>;
}
