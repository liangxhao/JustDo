export const SessionExportFormat = {
  Markdown: 'markdown', Json: 'json', Html: 'html',
} as const;

export type SessionExportFormat = typeof SessionExportFormat[keyof typeof SessionExportFormat];

export const sessionExportDiagramLimit = 16;

export interface SessionExportDiagram {
  placeholder: string;
  source: string;
}

export interface SessionExportDocument {
  title: string;
  displayTitle: string;
  format: SessionExportFormat;
  content: string;
  diagrams?: readonly SessionExportDiagram[];
}

export function sessionExportDiagramOpening(placeholder: string) {
  return '<span data-export-diagram="' + placeholder + '"></span><details class="diagram-source" open>';
}

export function isSessionExportFormat(value: unknown): value is SessionExportFormat {
  return value === SessionExportFormat.Markdown || value === SessionExportFormat.Json || value === SessionExportFormat.Html;
}
