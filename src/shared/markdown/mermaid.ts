export const mermaidSourceLimit = 20_000;
export const mermaidSvgLimit = 2 * 1024 * 1024;

export function markdownDiagramWithinLimits(source: string): boolean {
  return source.length <= mermaidSourceLimit && source.split('\n', 401).length <= 400 &&
    !/(?:\bclick\s|https?:|data:|\bimg\s*:|\bimage\s*:|<\s*(?:script|iframe|img)|%%\{)/i.test(source);
}
