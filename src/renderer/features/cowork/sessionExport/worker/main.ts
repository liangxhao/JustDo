import type { AppHistoryPresentation } from '@app-plugin/sdk/history-presentation';
import type { SessionExportHtmlResource } from '@shared/cowork/sessionExportHtmlPreview';

import { isAppHistoryNativeInput, readAppHistoryPresentation } from './historyPresentationContract';

type MermaidRenderer = typeof import('./mermaidSvg');
type AppReferenceProjection = typeof import('./appReference');
type HtmlPreview = typeof import('./htmlPreview');

let mermaid: Promise<MermaidRenderer> | undefined;
let presentations: Promise<readonly AppHistoryPresentation[]> | undefined;
let appReference: Promise<AppReferenceProjection> | undefined;
let htmlPreview: Promise<HtmlPreview> | undefined;

const entrypoints = {
  async collectSessionExportHtmlResources(source: string, styles: readonly SessionExportHtmlResource[]) {
    const { collectSessionExportHtmlResources } = await (htmlPreview ??= import('./htmlPreview'));
    return collectSessionExportHtmlResources(source, styles);
  },
  async prepareSessionExportHtmlPreview(source: string, resources: readonly SessionExportHtmlResource[]) {
    const { prepareSessionExportHtmlPreview } = await (htmlPreview ??= import('./htmlPreview'));
    return prepareSessionExportHtmlPreview(source, resources);
  },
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
  async projectSessionExportAppReferences(serializedMessages: string, sessionKey: string, sessionId: string) {
    if (!presentations || !sessionKey || !sessionId) throw new Error('History presentation unavailable');
    const messages: unknown = JSON.parse(serializedMessages);
    if (!Array.isArray(messages)) throw new Error('Invalid history presentation messages');
    await presentations;
    appReference ??= Promise.all([
      import('@/app/bundledMcpAppAdapters'),
      import('./appReference'),
    ]).then(([, projection]) => projection);
    const { projectSessionExportAppReference } = await appReference;
    return messages.map(message => projectSessionExportAppReference(message, { sessionKey, sessionId }));
  },
};

// Presentation modules run in this isolated world, so keep the host functions fixed.
Object.defineProperties(window, Object.fromEntries(
  Object.entries(entrypoints).map(([name, value]) => [name, { value }]),
));
