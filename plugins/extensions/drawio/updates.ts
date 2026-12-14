import { SaxesParser } from 'saxes';
import { validateDiagram } from './editor-resource.mjs';

type Replacement = { action: 'replace'; version: string; xml: string; summary: string };
export type CanvasAction = { action: 'read' } | Replacement;

// Model edits must describe a complete, uncompressed document. In particular,
// never let an empty mxfile or a malformed nested page erase the current graph.
export function checkUpdate(input: unknown): Replacement {
  const { version, summary } = (input ?? {}) as Partial<Replacement>;
  const { xml } = validateDiagram(input);
  const invalid = () => { throw new Error('Expected a complete uncompressed diagram and the version from read_diagram.'); };
  if (typeof version !== 'string' || !version || version.length > 64 ||
      typeof summary !== 'string' || !summary.trim() || summary.length > 180 || /[\p{Cc}\p{Cf}]/u.test(summary)) return invalid();
  const parser = new SaxesParser();
  const path: string[] = [];
  let models = 0;
  let pageModels = 0;
  let roots = 0;
  let cells = 0;
  parser.on('opentag', ({ name, attributes }) => {
    const parent = path.at(-1);
    if ((parent === 'mxfile' && name !== 'diagram') || (parent === 'diagram' && name !== 'mxGraphModel') ||
        (parent === 'mxGraphModel' && name !== 'root')) invalid();
    if (name === 'diagram') {
      if (parent !== 'mxfile') invalid();
      pageModels = 0;
    } else if (name === 'mxGraphModel') {
      if (parent && parent !== 'diagram') invalid();
      models++;
      pageModels++;
      roots = 0;
      cells = 0;
    } else if (name === 'root') {
      if (parent !== 'mxGraphModel') invalid();
      roots++;
    } else if (name === 'mxCell') {
      if (!path.includes('root')) invalid();
      cells++;
    }
    if (/^(?:script|iframe|embed|foreignObject)$/i.test(name)) invalid();
    for (const [key, value] of Object.entries(attributes)) {
      if (/^on/i.test(key) || (/^(?:link|href|src)$/i.test(key) && /^\s*(?:javascript|data):/i.test(value))) invalid();
    }
    path.push(name);
  });
  parser.on('closetag', () => {
    const tag = path.pop();
    if ((tag === 'mxGraphModel' && (roots !== 1 || cells < 2)) || (tag === 'diagram' && pageModels !== 1)) invalid();
  });
  parser.write(xml).close();
  if (!models) invalid();
  return { action: 'replace', version, xml, summary: summary.trim() };
}
