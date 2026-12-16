export const maxMcpExportBytes = 25 * 1024 * 1024;

const fileTypes: Readonly<Record<string, readonly string[]>> = {
  'application/vnd.jgraph.mxfile': ['drawio'],
  'application/xml': ['xml', 'drawio'],
  'image/svg+xml': ['svg'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
  'text/tab-separated-values': ['tsv'],
  'application/x-ndjson': ['ndjson'],
  'application/vnd.apache.arrow.file': ['arrow'],
  'text/markdown': ['md'],
  'text/html': ['html'],
  'application/json': ['json'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
};

export function readMcpExport(contents: unknown) {
  if (!Array.isArray(contents) || contents.length !== 1 || contents[0]?.type !== 'resource') return;
  const value: unknown = contents[0].resource;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { uri, mimeType, text, blob } = value as Record<string, unknown>;
  if (typeof uri !== 'string' || uri.length > 4096 || typeof mimeType !== 'string' || !Object.hasOwn(fileTypes, mimeType)) return;
  const path = URL.parse(uri)?.pathname;
  if (!path) return;
  let name: string;
  try { name = decodeURIComponent(path.split('/').at(-1) ?? ''); } catch { return; }
  if (!name || name.length > 200 || /[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(name) || /[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return;
  const dot = name.lastIndexOf('.');
  const extension = name.slice(dot + 1).toLowerCase();
  if (dot < 1 || !fileTypes[mimeType].includes(extension)) return;
  let bytes: Buffer;
  if (typeof text === 'string' && blob === undefined && Buffer.byteLength(text) <= maxMcpExportBytes) {
    bytes = Buffer.from(text);
  } else if (typeof blob === 'string' && text === undefined && blob.length <= Math.ceil(maxMcpExportBytes / 3) * 4 &&
      blob.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(blob)) {
    bytes = Buffer.from(blob, 'base64');
  } else return;
  if (!bytes.length || bytes.length > maxMcpExportBytes) return;
  return { name, extension, bytes };
}
