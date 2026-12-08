import { MAX_TERMINAL_STYLE_SPANS, type terminalSegments } from '@shared/openclaw/terminalOutput';
import { html, type TemplateResult } from 'lit';

export { isRawOnlyTerminalMatch, terminalSegments, terminalSourceOmissions } from '@shared/openclaw/terminalOutput';

export function renderTerminalPage(
  segments: ReturnType<typeof terminalSegments>,
  start: number,
  end: number,
) {
  let offset = 0;
  let styledSpans = 0;
  const visible: Array<string | TemplateResult> = [];
  for (const segment of segments) {
    const from = Math.max(0, start - offset);
    const to = Math.min(segment.text.length, end - offset);
    if (to > from) {
      const text = segment.text.slice(from, to);
      if ((segment.color || segment.bold) && styledSpans < MAX_TERMINAL_STYLE_SPANS) {
        styledSpans++;
        visible.push(html`<span
          style=${`color: ${segment.color || 'inherit'}; font-weight: ${segment.bold ? '600' : 'inherit'}`}
          >${text}</span
        >`);
      } else {
        const previous = visible[visible.length - 1];
        if (typeof previous === 'string') visible[visible.length - 1] = previous + text;
        else visible.push(text);
      }
    }
    offset += segment.text.length;
    if (offset >= end) break;
  }
  return visible;
}
