import { createContext } from 'react';
import { browserRecordingReference } from '@shared/browser/recording-reference.js';

export const FileScope = createContext<string | undefined>(undefined);

// Link recognition is only a presentation hint. Main checks each component
// and the workspace identity again on every explicit read or change.
export function relativeFile(root: string | undefined, input: string, lineReference = true) {
  if (!root || !input || input.length > 4096) return;
  let path = input.replaceAll('\\', '/');
  if (lineReference) path = path.replace(/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/, '');
  const base = root.replaceAll('\\', '/').replace(/\/?$/, '/');
  const prefix = path.slice(0, base.length);
  if (prefix === base || (/^[A-Z]:/i.test(base) && prefix.toLowerCase() === base.toLowerCase())) path = path.slice(base.length);
  path = path.replace(/^\.\//, '');
  if (browserRecordingReference(path)) return path;
  if (path.split('/').some(part => !part || part.startsWith('.') || /[\p{Cc}<>:"|?*]/u.test(part))) return;
  return path;
}
