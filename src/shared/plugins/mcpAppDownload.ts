import { isWorkspaceFileName } from '../preview/workspaceFiles';

export const MCP_APP_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;

// Directly launched programs, installers, scripts and shortcuts. The MIME is
// App-provided metadata and cannot establish whether a filename can launch code.
const APP_DOWNLOAD_LAUNCHER_SUFFIX =
  /\.(?:app|appimage|application|appref-ms|appx|appxbundle|bat|cmd|com|command|cpl|desktop|dll|exe|hta|jar|js|jse|lnk|msc|msi|msix|msixbundle|msp|pif|pkg|ps1|reg|scf|scr|sh|sys|url|vbe|vbs|webloc|wsf|wsh)$/i;
const APP_DOWNLOAD_MIME =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

export interface McpAppDownloadInput {
  fileName: string;
  mimeType: string;
  dataBase64: string;
  /** Host-owned Save dialog suggestion; never supplied by the sandboxed App. */
  cwd?: string;
}

export function validMcpAppDownloadBase64(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length % 4 === 0 &&
    value.length <= Math.ceil(MCP_APP_DOWNLOAD_MAX_BYTES / 3) * 4 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

export function validMcpAppDownloadName(name: unknown): name is string {
  return isWorkspaceFileName(name) &&
    name.length <= 200 &&
    !/[\u202a-\u202e\u2066-\u2069]/.test(name) &&
    !APP_DOWNLOAD_LAUNCHER_SUFFIX.test(name);
}

export function validMcpAppDownloadMime(mime: unknown): mime is string {
  return typeof mime === 'string' && mime.length <= 255 && APP_DOWNLOAD_MIME.test(mime);
}
