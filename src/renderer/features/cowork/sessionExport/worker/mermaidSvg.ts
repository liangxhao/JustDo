import mermaid from 'mermaid';

import { materializeMermaidSvg } from './materializeMermaidSvg';

export function initializeMermaidRendering(): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'default',
    flowchart: { htmlLabels: false },
    journey: { textPlacement: 'tspan' },
    // Journey's SVG labels share classes with the colored boxes behind them.
    themeCSS: 'text:is(.journey-section,.task):is(svg[aria-roledescription=journey] *) { fill: #333; }',
    arrowMarkerAbsolute: false,
    maxEdges: 500,
    maxTextSize: 20_000,
  });
}

export async function renderMermaidSvg(id: string, source: string): Promise<string> {
  const definition = source.trim();
  const frontMatter = /^---[\t ]*(?:\r?\n|$)/u.test(definition);
  if (
    definition.length > 20_000 ||
    definition.split('\n').length > 400 ||
    (frontMatter && !/^---[\t ]*\r?\n[\t ]*title[\t ]*:[^\r\n]+\r?\n---[\t ]*\r?\n/u.test(definition)) ||
    /(?:\bclick\s|https?:|data:|\bimg\s*:|\bimage\s*:|<\s*(?:script|iframe|img)|%%\{)/i.test(
      definition,
    )
  )
    throw new Error('Unsupported or oversized Mermaid diagram');
  try {
    // Mermaid measures temporary nodes in the renderer document.
    const { svg } = await mermaid.render(id, definition);
    try {
      return materializeMermaidSvg(svg, id) ?? svg;
    } catch {
      // A diagram that cannot be represented by the inline profile stays an inert image.
      return svg;
    }
  } catch (error) {
    if (typeof document !== 'undefined') {
      document.getElementById(`d${id}`)?.remove();
      document.getElementById(`i${id}`)?.remove();
      document.getElementById(id)?.remove();
    }
    throw error;
  }
}
