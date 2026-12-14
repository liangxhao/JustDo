import type { ComputerAction } from '../../plugins/extensions/computer/actions.js';

const actions: Record<ComputerAction['action'], [string, string]> = {
  screenshot: ['截取窗口并发送给模型', 'Capture window and share with model'],
  click: ['单击', 'Click'], double_click: ['双击', 'Double-click'], right_click: ['右击', 'Right-click'],
  move: ['移动鼠标', 'Move pointer'], scroll: ['滚动', 'Scroll'], type: ['输入文字', 'Type text'], press: ['按键', 'Press key'],
};

export function computerAction(content: string | undefined, zh: boolean) {
  if (!content) return;
  try {
    const { action } = JSON.parse(content);
    if (typeof action === 'string' && Object.hasOwn(actions, action))
      return actions[action as ComputerAction['action']][zh ? 0 : 1];
  } catch { /* Streaming and rejected arguments can be incomplete. */ }
}
