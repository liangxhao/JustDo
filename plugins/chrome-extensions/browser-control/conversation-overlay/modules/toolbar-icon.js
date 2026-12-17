/* global OffscreenCanvas, chrome, createImageBitmap */
const BASE_ICON_SIZE = 16;
const TOOLBAR_ICON_TRIM = 1;
// Keep the badge at the bottom edge to leave the main artwork visible.
const ON_GLYPHS = ['### ##..#', '#.# #.#.#', '### #..##'];
const LABEL_HEIGHT = ON_GLYPHS.length + 1;
const LABEL_WIDTH = ON_GLYPHS[0].length + 2;
const LABEL_TOP = BASE_ICON_SIZE - LABEL_HEIGHT;

let toolbarIcons;
let lastIconRequest;

function getToolbarTrim({ data, width, height }, maxTrim) {
  let trim = maxTrim;
  for (let y = 0; y < height && trim > 0; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distanceToEdge = Math.min(x, y, width - 1 - x, height - 1 - y);
      if (distanceToEdge < trim && data[(y * width + x) * 4 + 3] >= 128) {
        trim = distanceToEdge;
      }
    }
  }
  return trim;
}

async function loadToolbarIcons() {
  const { default_icon: paths } = chrome.runtime.getManifest().action;
  const normal = {};
  const connected = {};
  await Promise.all(
    Object.entries(paths).map(async ([size, path]) => {
      const response = await fetch(chrome.runtime.getURL(path));
      const bitmap = await createImageBitmap(await response.blob());
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      const scale = Number(size) / BASE_ICON_SIZE;
      context.drawImage(bitmap, 0, 0);
      const source = context.getImageData(0, 0, width, height);
      // Reduce the margin without clipping the visible outline at larger sizes.
      const trim = getToolbarTrim(source, TOOLBAR_ICON_TRIM * scale);
      if (trim > 0) {
        context.clearRect(0, 0, width, height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(
          bitmap,
          trim,
          trim,
          width - 2 * trim,
          height - 2 * trim,
          0,
          0,
          width,
          height,
        );
      }
      bitmap.close();
      normal[size] = trim > 0 ? context.getImageData(0, 0, width, height) : source;

      context.scale(scale, scale);
      context.fillStyle = '#087443';
      context.beginPath();
      context.roundRect(0, LABEL_TOP, LABEL_WIDTH, LABEL_HEIGHT, 1);
      context.fill();
      context.fillStyle = '#fff';
      for (const [row, glyphRow] of ON_GLYPHS.entries()) {
        for (let column = 0; column < glyphRow.length; column += 1) {
          if (glyphRow[column] === '#') {
            context.fillRect(column + 1, LABEL_TOP + row, 1, 1);
          }
        }
      }
      connected[size] = context.getImageData(0, 0, width, height);
    }),
  );
  return { normal, connected };
}

export async function updateToolbarIcon(isConnected) {
  let request;
  try {
    toolbarIcons ??= loadToolbarIcons().catch(error => {
      toolbarIcons = undefined;
      throw error;
    });
    const { normal, connected } = await toolbarIcons;
    // The relay may have changed state while the packaged images were loading.
    const imageData = isConnected() ? connected : normal;
    if (lastIconRequest?.imageData === imageData) return;

    request = { imageData };
    lastIconRequest = request;
    await chrome.action.setIcon({ imageData });
  } catch {
    if (lastIconRequest === request) lastIconRequest = undefined;
    console.warn('[ToolbarIcon] Could not update the toolbar icon');
  }
}
