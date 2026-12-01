import { isSendShortcut, matchesShortcut, resolveSendShortcut } from '@shared/app/shortcuts';
import type { KeyboardEvent } from 'react';

import { configService } from '@/services/config';

export function isComposerSendShortcut(
  event: KeyboardEvent<HTMLTextAreaElement>,
  shortcut: string = configService.getConfig().shortcuts.sendMessage,
): boolean {
  if (
    event.defaultPrevented ||
    event.key !== 'Enter' ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229 ||
    !isSendShortcut(shortcut)
  )
    return false;

  return matchesShortcut(event, resolveSendShortcut(shortcut, window.electron.platform));
}
