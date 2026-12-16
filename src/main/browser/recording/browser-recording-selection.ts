import type { BrowserExchange, BrowserStep, RecordingReviewExport } from '../../../shared/browser/browser.js';
import { RecordingAction, recordingText } from '../../../shared/browser/browser-recording-guest.js';
import type { RecordingBody, RecordingBodyDirection } from '../../../shared/browser/recording-network.js';

export function selectRecordingEvidence({ id, steps, requests, body }: {
  id?: string; steps: readonly BrowserStep[]; requests: readonly BrowserExchange[];
  body(id: number, direction: RecordingBodyDirection): RecordingBody | undefined;
}, input: unknown) {
  const value = input as Partial<RecordingReviewExport> | null;
  if (typeof value?.title !== 'string' || value.title.length > 160 ||
      (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000)) ||
      !Array.isArray(value.steps) || value.steps.length > steps.length || !Array.isArray(value.requests) ||
      value.requests.length > requests.length) return;
  const edits = new Map<number, RecordingReviewExport['steps'][number]>();
  for (const row of value.steps) {
    if (!row || !Number.isSafeInteger(row.id) || edits.has(row.id) ||
        [row.note, row.value].some(text => text !== undefined && (typeof text !== 'string' || text.length > 2000))) return;
    edits.set(row.id, row);
  }
  const chosen = steps.filter(step => edits.has(step.id));
  const requestIds = new Set(value.requests);
  const selected = requests.filter(row => requestIds.has(row.id));
  if (chosen.length !== edits.size || selected.length !== value.requests.length || (!chosen.length && !selected.length)) return;
  const changed = new Set<number>();
  const output = chosen.map(step => {
    const edit = edits.get(step.id)!;
    const note = edit.note && recordingText(edit.note, 2000);
    if (step.kind !== RecordingAction.Input || step.sensitive || edit.value === undefined || edit.value === step.value)
      return { ...step, note };
    changed.add(step.id);
    return { ...step, note, value: recordingText(edit.value, 2000), target: undefined, interaction: undefined };
  });
  return {
    id, title: value.title, note: value.note,
    steps: output.filter(step => !changed.has(step.captureFor ?? 0) && !changed.has(step.relatedStep ?? 0)),
    requests: selected.map(row => changed.has(row.step ?? 0) ? { ...row, step: undefined } : row),
    bodies: new Map(selected.map(({ id }) => [id, { request: body(id, 'request'), response: body(id, 'response') }])),
  };
}
