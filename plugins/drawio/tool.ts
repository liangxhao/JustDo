import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';

import { validateDiagram } from './editor-resource.mjs';

const DRAWIO_TOOL = 'create_diagram';
export const name = 'drawio';
export const inject = ['tools'];

export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: DRAWIO_TOOL,
    description: 'Create an editable draw.io diagram for the user to open in the desktop canvas. No file is written. Use complete XML with labels in the user’s language.',
    parameters: {
      xml: { type: 'string', required: true, description: 'A complete draw.io mxGraphModel or mxfile with vertices, geometry and edges, without Markdown fences.' },
      title: { type: 'string', description: 'Short diagram title' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, { signal }) {
      signal.throwIfAborted();
      const diagram = validateDiagram(args);
      return diagram.title;
    },
  }));
}

// Persisted tool arguments belong to the matched native call. The model's
// answer, a message marker or an unrelated tool cannot create an editor link.
export function diagramXml(toolName?: string, args?: string, isError?: boolean): string | undefined {
  if (toolName !== DRAWIO_TOOL || isError || !args) return;
  try {
    return validateDiagram(JSON.parse(args)).xml;
  } catch {
    return;
  }
}
