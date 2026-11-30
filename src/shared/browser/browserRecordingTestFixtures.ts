import type { BrowserAnnotationDraft } from './browserAnnotation';
import { serializeBrowserAnnotationContext } from './browserMessageContext';
import { type BrowserRecordingDraft, serializeRecording } from './browserRecording';

/** Simulate the persisted format written before network details became file-backed. */
export function legacyBrowserRecordingPrompt(
  userText: string,
  draft: BrowserRecordingDraft,
  annotations: readonly BrowserAnnotationDraft[] = [],
): string {
  const id = '12ab34cd56ef9800';
  const recording = JSON.stringify({
    ...JSON.parse(serializeRecording(draft, { preserveHistoryScreenshotReferences: true })),
    networkInstruction: 'Legacy inline network instructions.',
    network: draft.network,
  });
  const context = `recording-data-length:${recording.length}\n${recording}\n${serializeBrowserAnnotationContext(annotations)}`;
  return `<<<EXTERNAL_UNTRUSTED_CONTENT id="${id}">>>\nSource: Browser\n---\ncontent-length:${context.length}\n${context}\n<<<END_EXTERNAL_UNTRUSTED_CONTENT id="${id}">>>\n\n${userText}`;
}
