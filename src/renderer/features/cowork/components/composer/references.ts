export type ReferenceKind = 'session' | 'skill' | 'plugin';
export type Reference = { kind: ReferenceKind; id: string; label: string };

export function formatReference({ kind, id, label }: Reference) {
  const target = kind === 'session'
    ? btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(id)))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
    : encodeURIComponent(id).replaceAll('(', '%28').replaceAll(')', '%29');
  const title = label.replace(/\p{Cc}/gu, ' ').replace(/[\\\]]/gu, char => '\\' + char);
  return `@[${title}](dsh-${kind}:${target})`;
}

export function parseReference(label: string, kind: string, target: string): Reference | undefined {
  if (kind !== 'session' && kind !== 'skill' && kind !== 'plugin') return;
  try {
    if (target.length > 2048) return;
    const id: unknown = kind === 'session'
      ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(atob(target.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0)),
      ))
      : decodeURIComponent(target);
    if (typeof id === 'string' && id.length && id.length <= 512) {
      return { kind, id, label: label.replace(/\\([\\\]])/gu, '$1') };
    }
  } catch {
    // An ordinary mention with malformed metadata stays as text.
  }
}

export function activeSuggestion(text: string, caret: number) {
  const before = text.slice(0, caret);
  const command = /^\/([a-z][\w-]*|)$/i.exec(before);
  if (command && (caret === text.length || /\s/u.test(text[caret]))) {
    return { kind: 'command', query: command[1], start: 0, end: caret } as const;
  }
  const match = /(?:^|\s)@(?:"([^"\r\n]*)|([^"@[\s]*))$/u.exec(before);
  if (!match || (caret < text.length && !/\s/u.test(text[caret]))) return;
  const query = match[1] ?? match[2];
  return { kind: 'reference', query, start: caret - query.length - (match[1] === undefined ? 1 : 2), end: caret } as const;
}
