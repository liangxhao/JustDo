import { createContext } from 'react';

export const FileScope = createContext<string | undefined>(undefined);

// Link recognition is only a presentation hint. Main checks each component
// and the workspace identity again on every explicit read or change.
export function relativeFile(root: string | undefined, input: string) {
  if (!root || !input || input.length > 4096) return;
  let path = input.replaceAll('\\', '/').replace(/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/, '');
  const base = root.replaceAll('\\', '/').replace(/\/?$/, '/');
  const prefix = path.slice(0, base.length);
  if (prefix === base || (/^[A-Z]:/i.test(base) && prefix.toLowerCase() === base.toLowerCase())) path = path.slice(base.length);
  path = path.replace(/^\.\//, '');
  if (path.split('/').some(part => !part || part.startsWith('.') || /[\p{Cc}<>:"|?*]/u.test(part))) return;
  return path;
}

export function toolFile(root: string | undefined, { toolName, args }: Snapshot['messages'][number]) {
  if (root && args && ['write_file', 'read_file', 'edit_file'].includes(toolName ?? '')) {
    try {
      const { path } = JSON.parse(args);
      if (typeof path === 'string') return relativeFile(root, path);
    } catch { /* An incomplete argument never becomes an actionable path. */ }
  }
}
