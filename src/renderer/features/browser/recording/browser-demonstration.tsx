import { CameraIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { demoLimit, type BrowserRecording, type DemonstrationAction } from '@shared/browser/browser.js';
import type { SelectedAttachment } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';

export const demonstrationCopy = {
  zh: {
    failed: '录制操作未完成，请重试。', capture: '记录画面', requests: '请求', step: '步骤',
    denied: '截图失败。请检查网页是否已加载，或有输入框、内嵌网页等内容。',
  },
  en: {
    failed: 'The recording action did not complete. Try again.', capture: 'Capture', requests: 'Requests', step: 'Steps',
    denied: 'Capture failed. Check for page loading, form fields or embedded frames.',
  },
};

export type DemoDraft = (value: string, images?: SelectedAttachment[]) => void;

export function Capture({ data, act }: { data: BrowserRecording; act(action: DemonstrationAction): Promise<boolean> }) {
  const t = demonstrationCopy[useLanguage()];
  const [busy, lock] = useState(false);
  const showToast = useToast();
  const count = data.steps.filter(row => row.kind === 'picture').length;
  return <div id="browser-recording">
    <span>{t.step} {data.steps.length}/{demoLimit.steps}</span>
    {data.network && <span>{t.requests} {data.requests.length}/{demoLimit.requests}</span>}
    {data.pictures && <button id="browser-capture" disabled={data.paused || busy || count >= demoLimit.pictures || data.steps.length >= demoLimit.steps}
      onClick={async () => {
        lock(true);
        if (!await act('capture')) showToast(t.denied, 'error');
        lock(false);
      }}><CameraIcon /> {t.capture} {count}/{demoLimit.pictures}</button>}
  </div>;
}
