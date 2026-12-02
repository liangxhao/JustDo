/** @vitest-environment jsdom */

import { afterEach, expect, test, vi } from 'vitest';

import { WorkingTailMotion } from './working-tail-motion';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function fixture() {
  const root = document.createElement('div');
  root.innerHTML = `<div class="chat-container" style="padding-bottom:16px">
    <div class="chat-group--assistant chat-group--content" data-group-key="live-answer" data-reading-anchor="scoped-answer">
      <div data-quote-source>Complete answer</div>
    </div>
    <div class="chat-group--reading-indicator">Working</div>
  </div>`;
  document.body.append(root);
  const container = root.firstElementChild as HTMLElement;
  const row = container.firstElementChild as HTMLElement;
  const answer = row.querySelector<HTMLElement>('[data-quote-source]')!;
  const working = container.lastElementChild!;
  const animation = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), currentTime: null, onfinish: null };
  const animate = vi.fn(() => animation);
  Object.defineProperty(container, 'animate', { value: animate });
  const layout = vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 142));
  vi.spyOn(answer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 640, 30));
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  const motion = new WorkingTailMotion();
  motion.reset('current-session');
  return { root, container, row, answer, working, animate, animation, frame, layout, motion };
}

test('retains only the measured tail difference through the first committed layout', () => {
  const { root, working, animate, animation, frame, layout, motion } = fixture();
  motion.capture(root, true);
  working.remove();
  layout.mockReturnValue(new DOMRect(0, 0, 640, 126));
  motion.afterRender(root);

  expect(animate).toHaveBeenCalledWith([{ paddingBottom: '32px' }, { paddingBottom: '16px' }],
    expect.objectContaining({ duration: 180 }));
  expect(animation.pause).toHaveBeenCalledOnce();
  expect(animation.currentTime).toBe(0);
  expect(animation.play).not.toHaveBeenCalled();
  frame.mock.calls[0][0](16);
  expect(animation.play).toHaveBeenCalledOnce();
});

test.each([true, false])('uses a durable replacement only with exact approval (%s)', approved => {
  const { root, row, answer, working, animate, layout, motion } = fixture();
  motion.capture(root, true);
  const replacement = row.cloneNode(false) as HTMLElement;
  replacement.dataset.historyKey = 'history-answer';
  const durableAnswer = answer.cloneNode(true) as HTMLElement;
  vi.spyOn(durableAnswer, 'getBoundingClientRect').mockReturnValue(answer.getBoundingClientRect());
  replacement.append(durableAnswer);
  row.replaceWith(replacement);
  working.remove();
  layout.mockReturnValue(new DOMRect(0, 0, 640, 126));
  if (approved) motion.approveHistoryAnswer('history-answer');
  motion.afterRender(root);

  expect(animate).toHaveBeenCalledTimes(approved ? 1 : 0);
});

test('does not animate changes to an independent history segment below the working row', () => {
  const { root, container, working, animate, layout, motion } = fixture();
  container.setAttribute('data-following-history', '');
  motion.capture(root, true);
  working.remove();
  container.removeAttribute('data-following-history');
  layout.mockReturnValue(new DOMRect(0, 0, 640, 126));
  motion.afterRender(root);

  expect(animate).not.toHaveBeenCalled();
});
