import { screen } from 'electron';

import { DEFAULT_MAIN_WINDOW_SIZE } from '../../../shared/app/windowGeometry';

const MIN_MAIN_WINDOW_SIZE = { width: 800, height: 600 } as const;

export function getMainWindowGeometry() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  return {
    width: Math.min(DEFAULT_MAIN_WINDOW_SIZE.width, workArea.width),
    height: Math.min(DEFAULT_MAIN_WINDOW_SIZE.height, workArea.height),
    minWidth: Math.min(MIN_MAIN_WINDOW_SIZE.width, workArea.width),
    minHeight: Math.min(MIN_MAIN_WINDOW_SIZE.height, workArea.height),
  };
}
