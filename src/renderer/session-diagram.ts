import { renderSanitizedMermaid } from './shared/dom/mermaid.js';

async function renderSessionDiagram(source: string) {
  try {
    const result = await renderSanitizedMermaid(source, 'default');
    return result?.svg;
  } catch {
    return undefined;
  }
}

Object.defineProperty(window, 'renderSessionDiagram', { value: renderSessionDiagram });
