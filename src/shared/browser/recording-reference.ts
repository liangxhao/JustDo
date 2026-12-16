export const browserRecordingDirectory = '.agent-tasks/browser-recordings';

const revisionPath = /^\.agent-tasks\/browser-recordings\/rec-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/revisions\/rev-([a-f0-9]{64})\.json$/u;
const devRevisionPath = /^\.agent-tasks\/browser-recordings\/(rec-[a-z0-9]{10})\/revisions\/(rev-[a-f0-9]{12})\.json$/u;

export function browserRecordingReference(value: string) {
  const match = revisionPath.exec(value);
  if (match && match[0] === value) return { path: value, recordingId: match[1], digest: match[2] };
}

export function devBrowserRecordingReference(value: string) {
  const match = devRevisionPath.exec(value);
  if (match && match[0] === value) return { recordingId: match[1], revision: match[2] };
}

export function mentionsBrowserRecording(text: string, reference: string) {
  return !!browserRecordingReference(reference) && text.includes('](./' + reference + ')');
}
