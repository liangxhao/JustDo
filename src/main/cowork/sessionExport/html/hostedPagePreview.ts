import {
  SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT,
  SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT,
  type SessionExportHtmlPreview,
  type SessionExportHtmlResource,
  type SessionExportHtmlResourceReference,
} from '../../../../shared/cowork/sessionExportHtmlPreview';
import type { SessionExportHostedPageReader } from './readHostedPage';
import type { createSessionExportDiagramRenderer } from './renderer';

export type SessionExportHostedPreviewRender = (
  target: Parameters<SessionExportHostedPageReader>[0],
) => Promise<SessionExportHtmlPreview | undefined>;

const PAGE_TIMEOUT_MS = 10_000;
const RESOURCE_BATCH_SIZE = 6;

export function createSessionExportHostedPreview(
  readPage: SessionExportHostedPageReader,
  renderer: Pick<ReturnType<typeof createSessionExportDiagramRenderer>, 'collectHtmlResources' | 'prepareHtmlPreview'>,
  signal: AbortSignal,
  assertCurrent: () => void,
): SessionExportHostedPreviewRender {
  return async target => {
    assertCurrent();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
    try {
      const page = await readPage(target, deadline);
      if (!page) return;
      const references = await renderer.collectHtmlResources(page.source);
      const resources: SessionExportHtmlResource[] = [];
      let remaining = SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT - page.source.length;

      const load = async (refs: readonly SessionExportHtmlResourceReference[]) => {
        for (let index = 0; index < refs.length && !deadline.aborted && remaining > 0; index += RESOURCE_BATCH_SIZE) {
          const batch = refs.slice(index, index + RESOURCE_BATCH_SIZE);
          const values = await Promise.all(batch.map(ref => page.readResource(ref, deadline)));
          for (const [i, value] of values.entries()) {
            if (!value || value.length > remaining) continue;
            resources.push({ ...batch[i], value });
            remaining -= value.length;
          }
        }
      };

      await load(references.filter(ref => ref.kind === 'stylesheet'));
      const assetReferences = resources.length && !deadline.aborted
        ? await renderer.collectHtmlResources(page.source, resources)
        : references;
      await load(assetReferences.filter(ref => ref.kind === 'asset')
        .slice(0, SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT - resources.length));
      return await renderer.prepareHtmlPreview(page.source, resources);
    } catch {
      // Missing content is optional. The existing export source check still runs.
      return undefined;
    } finally {
      assertCurrent();
    }
  };
}
