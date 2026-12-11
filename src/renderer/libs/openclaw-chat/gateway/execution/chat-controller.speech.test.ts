import { afterEach, expect, test, vi } from 'vitest';

import { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('requests speech through the app bridge without a Gateway connection', async () => {
  const controller = new ChatController();
  const response = {
    audioBase64: 'UklGRg==',
    provider: 'tts-local-cli',
    outputFormat: 'wav',
  };
  const request = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('window', { electron: { speechSynthesis: { speak: request } } });

  await expect(controller.speak('你好')).resolves.toEqual(response);
  expect(request).toHaveBeenCalledWith('你好');
});
