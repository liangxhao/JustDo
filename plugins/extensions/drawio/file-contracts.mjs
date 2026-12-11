// A fixed launch hint distinguishes a file-open failure from a blank editor.
export const DRAWIO_FILE_LAUNCH_HINT = '/opened-file';
// Keep the workspace input budget within the host's Save As byte budget.
export const DRAWIO_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const DRAWIO_XML_MAX_BYTES = 1024 * 1024;

export function isDrawioFileName(value) {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    /^[^/\\]+\.drawio$/i.test(value) &&
    Array.from(value).every(character => character.charCodeAt(0) >= 32)
  );
}
