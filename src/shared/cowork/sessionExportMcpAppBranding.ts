import {
  MAX_MCP_APP_ICON_SOURCE_CHARS,
  type McpAppIconCatalog,
  readInlineMcpAppIconSource,
  resolveMcpAppIcons,
  selectMcpAppIcon,
} from '../plugins/mcpAppIcons';
import { type McpAppDescriptor, type McpAppIcon, mcpAppRecord as record } from '../plugins/mcpApps';

export type SessionExportMcpAppBranding = McpAppIconCatalog & {
  sessionKey: string;
  nativeSessionId: string;
};

const MAX_SERVERS = 64;
const MAX_ENTRYPOINTS = 128;
const MAX_ICONS = 16;
const MAX_ICON_CHARS = 128 * 1024;

function readIdentity(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength &&
    value === value.trim() && !/\p{Cc}/u.test(value) ? value : undefined;
}

/** Copy only bounded icon metadata from an already loaded MCP Apps catalog. */
export function readSessionExportMcpAppBranding(
  value: unknown,
  validateIcon?: (src: string) => boolean,
): SessionExportMcpAppBranding | undefined {
  const catalog = record(value);
  const sessionKey = readIdentity(catalog?.sessionKey, 512);
  const nativeSessionId = readIdentity(catalog?.nativeSessionId, 256);
  if (!sessionKey || !nativeSessionId || !Array.isArray(catalog?.servers)) return;

  let remainingChars = MAX_ICON_CHARS;
  let remainingEntrypoints = MAX_ENTRYPOINTS;
  const readIcons = (value: unknown): McpAppIcon[] | undefined => {
    if (!Array.isArray(value)) return;
    const icons: McpAppIcon[] = [];
    for (const entry of value.slice(0, MAX_ICONS)) {
      const icon = record(entry);
      const src = icon?.src;
      const theme = icon?.theme;
      if (typeof src !== 'string' || src.length > MAX_MCP_APP_ICON_SOURCE_CHARS || src.length > remainingChars) continue;
      remainingChars -= src.length;
      if (!(validateIcon ? validateIcon(src) : readInlineMcpAppIconSource(src))) continue;
      if (theme === 'light' || theme === 'dark') icons.push({ src, theme });
      else if (theme === undefined) icons.push({ src });
    }
    return icons.length ? icons : undefined;
  };

  const servers = catalog.servers.slice(0, MAX_SERVERS).flatMap(value => {
    const candidate = record(value);
    const serverName = readIdentity(candidate?.serverName, 256);
    if (!serverName) return [];
    const icons = readIcons(candidate?.icons);
    const entries = Array.isArray(candidate?.entrypoints) ? candidate.entrypoints.slice(0, remainingEntrypoints) : [];
    remainingEntrypoints -= entries.length;
    const entrypoints = entries.flatMap(value => {
      const entry = record(value);
      const toolName = readIdentity(entry?.toolName, 256);
      const resourceUri = readIdentity(entry?.resourceUri, 2048);
      if (!toolName || !resourceUri?.startsWith('ui://')) return [];
      const icons = readIcons(entry?.icons);
      return icons ? [{ toolName, resourceUri, icons }] : [];
    });
    return icons || entrypoints.length ? [{ serverName, ...(icons ? { icons } : {}), entrypoints }] : [];
  });
  return servers.length ? { sessionKey, nativeSessionId, servers } : undefined;
}

export function resolveSessionExportMcpAppIcons(
  branding: SessionExportMcpAppBranding | undefined,
  identity: Pick<McpAppDescriptor, 'serverName' | 'toolName' | 'uiResourceUri'>,
): { light?: string; dark?: string } | undefined {
  const icons = resolveMcpAppIcons(branding, identity);
  const light = selectMcpAppIcon(icons, 'light')?.src;
  const dark = selectMcpAppIcon(icons, 'dark')?.src;
  return light || dark ? { light, dark } : undefined;
}
