export const SessionExportFormat = {
  Markdown: 'markdown', Json: 'json', Html: 'html',
} as const;

export type SessionExportFormat = typeof SessionExportFormat[keyof typeof SessionExportFormat];

export interface SessionExportDocument {
  title: string;
  format: SessionExportFormat;
  content: string;
}

export function isSessionExportFormat(value: unknown): value is SessionExportFormat {
  return value === SessionExportFormat.Markdown || value === SessionExportFormat.Json || value === SessionExportFormat.Html;
}
