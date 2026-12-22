export const ComposerCatalogKind = {
  Goal: 'goal',
  Command: 'command',
  Skill: 'skill',
} as const;

export interface ComposerCatalogSelection {
  kind: (typeof ComposerCatalogKind)[keyof typeof ComposerCatalogKind];
  label: string;
  prefix: string;
  acceptsBody: boolean;
  requiresBody?: boolean;
}

export interface DraftCatalogSelection extends ComposerCatalogSelection {
  contextKey: string;
}

export function composeCatalogPrompt(
  value: string,
  selection: ComposerCatalogSelection | undefined,
): string | null {
  if (!selection) return value;
  const body = value.trim();
  if ((!body && selection.requiresBody) || (body && !selection.acceptsBody)) return null;
  return body ? `${selection.prefix} ${body}` : selection.prefix;
}
