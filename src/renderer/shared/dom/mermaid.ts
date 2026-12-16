import DOMPurify from 'dompurify';

import { markdownDiagramWithinLimits, mermaidSourceLimit, mermaidSvgLimit } from '@shared/markdown/mermaid.js';

let sequence = 0;

export async function renderSanitizedMermaid(source: string, theme: 'dark' | 'default', current?: () => boolean) {
  const definition = source.trim();
  if (!markdownDiagramWithinLimits(definition)) return { limit: true } as const;
  const { default: mermaid } = await import('mermaid');
  if (current && !current()) return;
  mermaid.initialize({
    maxTextSize: mermaidSourceLimit, maxEdges: 500, startOnLoad: false, securityLevel: 'strict', theme,
    flowchart: { htmlLabels: false },
  });
  const host = document.createElement('div');
  host.style.cssText = 'position: fixed; visibility: hidden; pointer-events: none;';
  document.body.append(host);
  try {
    const { svg } = await mermaid.render('markdown-diagram-' + ++sequence, definition, host);
    if (current && !current()) return;
    if (svg.length > mermaidSvgLimit) return { limit: true } as const;
    const safe = DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['script', 'foreignObject', 'image', 'use', 'animate', 'animateMotion', 'animateTransform', 'set'],
    });
    return new TextEncoder().encode(safe).byteLength <= mermaidSvgLimit ? { svg: safe } : { limit: true } as const;
  } finally {
    host.remove();
  }
}
