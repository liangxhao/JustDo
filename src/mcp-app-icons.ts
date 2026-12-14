export interface McpAppIcon {
  src: string;
  theme?: 'light' | 'dark';
}

const maxSourceChars = 2048;
const maxCandidates = 16;
const inlineIcon = /^data:image\/(png|jpeg|gif|webp|svg\+xml)(?:;charset=utf-8)?(?:;base64)?,[^\r\n]+$/iu;

function isInlineIconSource(src: unknown): src is string {
  return typeof src === 'string' && src.length <= maxSourceChars && inlineIcon.test(src);
}

/** Display metadata only. Keep one bounded inline candidate for each theme and one default. */
export function readMcpAppIcons(value: unknown): McpAppIcon[] | undefined {
  if (!Array.isArray(value)) return;
  const icons: McpAppIcon[] = [];
  for (const entry of value.slice(0, maxCandidates)) {
    if (!entry || typeof entry !== 'object') continue;
    const { src, theme } = entry as { src?: unknown; theme?: unknown };
    if (!isInlineIconSource(src) || (theme !== undefined && theme !== 'light' && theme !== 'dark') ||
      icons.some(icon => icon.theme === theme)) continue;
    icons.push({ src, theme });
    if (icons.length === 3) break;
  }
  return icons.length ? icons : undefined;
}

export function selectMcpAppIcon(icons: readonly McpAppIcon[] | undefined, theme: 'light' | 'dark',
  failed: readonly string[] = []): McpAppIcon | undefined {
  const matches = icons?.filter(icon => isInlineIconSource(icon.src) && !failed.includes(icon.src));
  return matches?.find(icon => icon.theme === theme) ?? matches?.find(icon => icon.theme === undefined);
}
