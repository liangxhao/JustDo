/** Update source for Windows release builds. Leave feedUrl empty for offline builds. */
export const APP_UPDATE_CONFIG = Object.freeze({
  feedUrl: '',
  releaseHistory: Object.freeze({
    maxBytes: 1_048_576,
    maxEntries: 200,
    maxReleaseDateLength: 64,
    maxReleaseNotesLength: 100_000,
  }),
});
