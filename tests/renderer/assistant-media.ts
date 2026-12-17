import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { writeMediaFixtures } from '../workspace-window/files.js';

interface Harness {
  run<T>(script: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(name: string, script: string): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  workspace: string;
}

export async function verifyAssistantMedia({ run, click, check, send, reply, capture, workspace }: Harness) {
  const dimensions = [[640, 160], [120, 480], [36, 24], [480, 320], [420, 270], [150, 300], [660, 440], [210, 210], [80, 100], [410, 110]];
  const images = dimensions.map(([width, height], index) => {
    const name = `交付图片 ${index + 1}.svg`;
    writeFileSync(resolve(workspace, name), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<rect width="100%" height="100%" fill="hsl(${index * 37} 55% 55%)"/></svg>`);
    return name;
  });
  writeMediaFixtures(workspace);
  writeFileSync(resolve(workspace, '损坏的图片.png'), 'Invalid image bytes');
  const currentTurns = await run<number>("root?.querySelectorAll('.chat-group--user').length ?? 0");
  async function deliver(paths: readonly string[], turn: number) {
    const batches = [];
    for (let i = 0; i < paths.length; i += 4) batches.push(paths.slice(i, i + 4).map(path => ({ path })));
    await send('assistant-media-present ' + JSON.stringify(batches));
    assert.equal(await reply(turn), '已收到工具结果');
    await check('present publishes every file in this turn', `(await (async () => {
      const { messages } = await window.harness.state();
      const files = messages.slice(messages.findLastIndex(row => row.role === 'user') + 1)
        .flatMap(row => row.delivery?.files ?? []).map(file => file.path.replaceAll(String.fromCharCode(92), '/').split('/').at(-1));
      return ${JSON.stringify(paths)}.every(name => files.includes(name));
    })())`);
  }
  const current = ".chat-turn:last-of-type ";
  const media = (file: string) => current + `[data-media-path="${file}"]`;
  const gallery = current + '.chat-media-gallery';
  const firstRow = gallery + ' .chat-media-image-row:first-child';
  const locate = async (selector: string) => {
    const target = `q(${JSON.stringify(selector)})`;
    await check('locate ' + selector, target);
    await run(`${target}.scrollIntoView({ block: 'center' })`);
  };

  await deliver([images[0]], currentTurns + 1);
  await locate(media(images[0]));
  await check('one delivered image uses the JustDo preview limit and preserves its aspect ratio', `(() => {
    const img = q(${JSON.stringify(firstRow + ' img')});
    const box = img?.getBoundingClientRect();
    return img?.naturalWidth === 640 && box.width === 200 && box.height === 50;
  })()`);
  await click(media(images[0]) + ' .chat-media-image');
  await check('image lightbox uses the original file', "q('.attachment-preview[open] img')?.naturalWidth === 640");
  await click('.attachment-preview[open] button');
  await click(media(images[0]) + ' .chat-media-open');
  await check('delivered image opens in the existing file sidebar', "q('.file-content:not([hidden]) #file-image')?.naturalWidth === 640");
  await click('#panel-close');

  await deliver([...images, '声音.wav', '视频.webm', '损坏的图片.png'], currentTurns + 2);
  await locate(firstRow);
  await check('mixed images sit close together and preserve their shape and order', `(() => {
    const gallery = q(${JSON.stringify(gallery)});
    const row = gallery.firstElementChild;
    const boxes = [...row.querySelectorAll('img')].map(img => img.getBoundingClientRect());
    const target = row.lastElementChild.querySelector('.chat-media-image').getBoundingClientRect();
    const open = row.lastElementChild.querySelector('.chat-media-open').getBoundingClientRect();
    const scroller = gallery.closest('.chat-scroll');
    if (boxes.length !== 3 || !boxes.every(box => Math.abs(box.top - boxes[0].top) < 1)) return false;
    return [...gallery.children].map(row => row.children.length).join(',') === '3,3,3,2' &&
      scroller.scrollWidth <= scroller.clientWidth + 1 &&
      boxes[1].left - boxes[0].right <= 9 && boxes[2].left - boxes[1].right <= 13 &&
      target.width >= 44 && target.height >= 44 && open.top >= target.bottom &&
      boxes[0].width <= 200 && Math.abs(boxes[0].width / boxes[0].height - 4) < 0.02 &&
      boxes[1].height === 200 && boxes[1].width === 50 && boxes[2].width === 36 && boxes[2].height === 24;
  })()`);
  await capture('desktop-assistant-media-gallery.png');
  await click(media(images[2]) + ' .chat-media-image');
  await check('the small image still opens at its original dimensions', `
    q('.attachment-preview[open] img')?.naturalWidth === 36 && q('.attachment-preview[open] img')?.naturalHeight === 24`);
  await click('.attachment-preview[open] button');
  const galleryElement = `q(${JSON.stringify(gallery)})`;
  await run(`(${galleryElement}.style.maxWidth = '250px')`);
  try {
    await check('mixed images shrink with a narrow conversation without overflowing', `(() => {
      const row = ${galleryElement}.firstElementChild;
      const bounds = row.getBoundingClientRect();
      const landscape = row.querySelector('img')?.getBoundingClientRect();
      return bounds.width <= 250 && landscape?.width < 200 && landscape.width > 100 &&
        Math.abs(landscape.width / landscape.height - 4) < 0.02 &&
        [...row.children].every(item => item.getBoundingClientRect().right <= bounds.right + 1);
    })()`);
  } finally { await run(`${galleryElement}.style.removeProperty('max-width')`); }
  await locate(media('损坏的图片.png'));
  await check('images after the ninth slot appear directly and keep their usable fallback action', `
    q(${JSON.stringify(media(images[9]))}) &&
    q(${JSON.stringify(media('损坏的图片.png') + ' .chat-file-card')})?.draggable === true`);

  await locate(media('声音.wav'));
  await check('delivered WAV loads into an inline audio player', `(() => {
    const player = q(${JSON.stringify(media('声音.wav') + ' audio')});
    return player?.controls && player.duration === 1 && player.paused;
  })()`);
  await locate(media('视频.webm'));
  await check('delivered WebM loads into an inline video player', `(() => {
    const player = q(${JSON.stringify(media('视频.webm') + ' video')});
    return player?.controls && player.videoWidth === 32 && player.paused;
  })()`);
  await capture('desktop-assistant-media-players.png');

  const work = JSON.stringify(workspace);
  assert.equal(await run(`window.harness.files.previewMessageMedia('another-session', ${work}, '声音.wav')`), null);
  assert.equal(await run(`(async () => {
    const { sessionId } = await window.harness.state();
    return window.harness.files.previewMessageMedia(sessionId, ${work}, '../声音.wav');
  })()`), null);
}
