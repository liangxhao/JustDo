import { type BrowserRecordingDraft, serializeRecording } from '@shared/browser/browserRecording';
import { readRecordingFileReference } from '@shared/browser/browserRecordingFiles';

export function withoutRecordingFilesForSend(draft: BrowserRecordingDraft): BrowserRecordingDraft {
  return { ...draft, recordingRef: undefined, recordingDetailsUnavailable: true };
}

export async function prepareBrowserRecordingForSend(
  draft: BrowserRecordingDraft,
  sessionId: string,
  workspaceRoot?: string,
  createsWorktree = false,
): Promise<BrowserRecordingDraft> {
  if (draft.recordingDetailsUnavailable && draft.capturedNetwork && !draft.recordingArtifact) {
    // This recording originated in a workspace that could not retain its files.
    return { ...draft, recordingRef: undefined };
  }
  const noAttachment = () => ({ ...draft, recordingRef: undefined, recordingDetailsUnavailable: undefined });
  const selected = draft.recordingArtifact
    ? draft.recordingArtifact.include !== false && draft.recordingArtifact.requestCount > 0
    : draft.capturedNetwork
      ? draft.capturedNetwork.include === true
      : Boolean(draft.network?.entries.length || draft.recordingRef);
  if (!selected) {
    return draft.recordingArtifact || draft.capturedNetwork || draft.recordingRef
      ? noAttachment()
      : draft;
  }

  if (!createsWorktree) {
    try {
      const result = await window.electron?.browser?.recordingFiles?.({
        action: 'prepare',
        sessionId,
        draft: draft.sessionId ? draft : { ...draft, sessionId },
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      if (result?.status === 'prepared') {
        const recordingRef = readRecordingFileReference(result.reference);
        if (recordingRef) return { ...draft, recordingRef, recordingDetailsUnavailable: undefined };
      }
      if (result?.status === 'empty') return noAttachment();
    } catch {
      // The captured steps can still be sent if workspace files are unavailable.
    }
  }
  return withoutRecordingFilesForSend(draft);
}

export function sameRecordingPreparationSource(
  left: BrowserRecordingDraft,
  right: BrowserRecordingDraft,
): boolean {
  const options = { preserveHistoryScreenshotReferences: true };
  return serializeRecording(left, options) === serializeRecording(right, options) &&
    JSON.stringify(left.network) === JSON.stringify(right.network);
}
