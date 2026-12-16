export type RecordingBodyDirection = 'request' | 'response';
export type RecordingBodyState = 'saved' | 'empty' | 'unavailable' | 'too-large' | 'protected' | 'unsupported';
export type RecordingBody = { state: 'saved'; format: 'json' | 'form'; text: string } |
  { state: Exclude<RecordingBodyState, 'saved'> };
export type RecordingExchangeBodies = Partial<Record<RecordingBodyDirection, RecordingBody>>;

export const recordingNetworkBodyLimit = 64 * 1024;
export const recordingNetworkTotalBodyLimit = 4 * 1024 * 1024;
