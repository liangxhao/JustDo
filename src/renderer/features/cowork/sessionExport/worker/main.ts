import type { AppHistoryPresentation } from '@app-plugin/sdk/history-presentation';

import { isAppHistoryNativeInput, readAppHistoryPresentation } from './historyPresentationContract';

type MermaidRenderer = typeof import('./mermaidSvg');

let mermaid: Promise<MermaidRenderer> | undefined;
let presentations: Promise<readonly AppHistoryPresentation[]> | undefined;

const entrypoints = {
  async renderSessionExportDiagram(source: string): Promise<string> {
    mermaid ??= import('./mermaidSvg').then(module => {
      module.initializeMermaidRendering();
      return module;
    });
    const { renderMermaidSvg } = await mermaid;
    return renderMermaidSvg(`session-diagram-${crypto.randomUUID()}`, source);
  },
  async initializeSessionExportHistory(serializedEntries: string): Promise<boolean> {
    if (presentations) throw new Error('History presentation already initialized');
    const entries: unknown = JSON.parse(serializedEntries);
    if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string'))
      throw new Error('Invalid history presentation entries');
    presentations = Promise.all(entries.map(async entry =>
      readAppHistoryPresentation(await import(/* @vite-ignore */ entry)),
    ));
    await presentations;
    return true;
  },
  async hiddenSessionExportMessages(serializedMessages: string): Promise<boolean[]> {
    if (!presentations) throw new Error('History presentation unavailable');
    const messages: unknown = JSON.parse(serializedMessages);
    if (!Array.isArray(messages)) throw new Error('Invalid history presentation messages');
    const rules = await presentations;
    return messages.map(message => rules.some(rule => {
      const value = rule.nativeInput?.(message);
      if (value === undefined) return false;
      if (!isAppHistoryNativeInput(value)) throw new Error('Invalid history presentation result');
      return true;
    }));
  },
};

// Presentation modules run in this isolated world, so keep the host functions fixed.
Object.defineProperties(window, Object.fromEntries(
  Object.entries(entrypoints).map(([name, value]) => [name, { value }]),
));
