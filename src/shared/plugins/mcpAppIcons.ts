import type { McpAppDescriptor, McpAppIcon } from './mcpApps';

export type McpAppIconCatalog = {
  readonly servers: readonly {
    serverName: string;
    icons?: readonly McpAppIcon[];
    entrypoints: readonly { toolName: string; resourceUri: string; icons?: readonly McpAppIcon[] }[];
  }[];
};

export const MAX_MCP_APP_ICON_SOURCE_CHARS = 2048;
const INLINE_MCP_APP_ICON = /^data:image\/(png|jpeg|gif|webp|svg\+xml)(?:;charset=utf-8)?(;base64)?,/iu;

export function readInlineMcpAppIconSource(value: unknown) {
  if (typeof value !== 'string' || value.length > MAX_MCP_APP_ICON_SOURCE_CHARS) return;
  const header = INLINE_MCP_APP_ICON.exec(value);
  if (header) return { mimeSubtype: header[1].toLowerCase(), base64: Boolean(header[2]), data: value.slice(header[0].length) };
}

/** Display metadata only; callers supply an admitted view or a real catalog entry. */
export function resolveMcpAppIcons(
  catalog: McpAppIconCatalog | undefined,
  identity: Pick<McpAppDescriptor, 'serverName'> &
    Partial<Pick<McpAppDescriptor, 'toolName' | 'uiResourceUri'>>,
): readonly McpAppIcon[] | undefined {
  const server = catalog?.servers.find(item => item.serverName === identity.serverName);
  const entry = server?.entrypoints.find(
    item =>
      item.toolName === identity.toolName &&
      (identity.uiResourceUri === undefined || item.resourceUri === identity.uiResourceUri),
  );
  return entry?.icons?.length ? entry.icons : server?.icons;
}

/** Icons travel inline with discovery; never fetch a public or local image URL. */
export function selectMcpAppIcon(
  icons: readonly McpAppIcon[] | undefined,
  theme: 'light' | 'dark',
  failed: readonly string[] = [],
): McpAppIcon | undefined {
  const candidates =
    icons?.filter(
      icon =>
        readInlineMcpAppIconSource(icon.src) &&
        !failed.includes(icon.src),
    ) ?? [];
  return candidates.find(icon => icon.theme === theme) ?? candidates.find(icon => !icon.theme);
}
