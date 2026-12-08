export const SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT = 8 * 1024 * 1024;
export const SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT = 32 * 1024 * 1024;
export const SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT = 96;

export type SessionExportHtmlResourceReference = {
  kind: 'stylesheet' | 'asset';
  reference: string;
  /** The main document's stylesheet href when a CSS asset is relative to that stylesheet. */
  stylesheet?: string;
};

export type SessionExportHtmlResource = SessionExportHtmlResourceReference & { value: string };

export type SessionExportHtmlPreview = {
  htmlOpen: string;
  head: string;
  body: string;
};
