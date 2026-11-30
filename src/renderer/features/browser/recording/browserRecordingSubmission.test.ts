import type { BrowserRecordingDraft } from '@shared/browser/browserRecording';
import { expect, it } from 'vitest';

import { recordingSubmissionIssue } from './browserRecordingSubmission';

const recording: BrowserRecordingDraft = {
  id: 'r',
  sessionId: 's',
  profile: 'embedded',
  title: '',
  note: '',
  startedAt: 0,
  steps: [{ id: 's', action: 'click', pageId: 'tab', at: 0, url: 'https://example.test/', title: '' }],
  images: [{ stepId: 's', fileName: 's.jpg', dataUrl: 'data:image/jpeg;base64,QQ==' }],
};

it('requires explicit steps-only selection for a model without images', () => {
  expect(recordingSubmissionIssue(recording, [], false)).toBe('recordingVision');
  expect(recordingSubmissionIssue({ ...recording, images: [] }, [], false)).toBeNull();
});

it('counts all attachments when validating a recording submission', () => {
  const attachments = [
    { name: 'image.jpg', mimeType: 'image/jpeg', base64Data: 'A'.repeat(28 * 1024 * 1024) },
  ];
  expect(recordingSubmissionIssue(recording, attachments, true)).toBe('recordingPayloadLimit');
  expect(recordingSubmissionIssue(recording, [], true)).toBeNull();
});

it('allows a recording without operation steps only once its network file is ready', () => {
  const networkOnly = { ...recording, steps: [], images: [] };
  expect(recordingSubmissionIssue(networkOnly, [], false)).toBe('recordingNetworkOnlySubmission');
  expect(recordingSubmissionIssue({
    ...networkOnly,
    recordingRef: { recordingId: 'rec-7m4k9q2x8d', revision: 'rev-000001', requestCount: 1 },
  }, [], false)).toBeNull();
});
