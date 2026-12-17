import { useEffect, useRef, useState } from 'react';

import type { AppUpdateState } from '@shared/app/appUpdate.js';
import { useToast } from '@/app/shell/toast-context';
import { useLanguage } from '@/services/i18n';

const notices = {
  zh: {
    available: (version: string) => `发现新版本 ${version}，可在「关于与帮助」下载。`,
    downloaded: (version: string) => `版本 ${version} 已下载，可在「关于与帮助」安装。`,
  },
  en: {
    available: (version: string) => `Version ${version} is available to download in About & Help.`,
    downloaded: (version: string) => `Version ${version} is ready to install in About & Help.`,
  },
};

export function useAppUpdate(inSettings: boolean) {
  const [state, setState] = useState<AppUpdateState | null>();
  const noticed = useRef<{ available?: string; downloaded?: string }>({});
  const showToast = useToast();
  const language = useLanguage();

  useEffect(() => {
    const bridge = window.harness.appUpdate;
    let active = true;
    const receive = (next: AppUpdateState) => {
      if (active) setState(current => current && current.revision > next.revision ? current : next);
    };
    const unsubscribe = bridge.subscribe(receive);
    void bridge.state().then(receive).catch(() => {
      if (active) setState(current => current ?? null);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const phase = state?.phase;
  const version = state?.availableVersion;
  useEffect(() => {
    if (inSettings || !version || (phase !== 'available' && phase !== 'downloaded') || noticed.current[phase] === version) return;
    noticed.current[phase] = version;
    showToast(notices[language][phase](version), 'info');
  }, [inSettings, language, phase, showToast, version]);

  return state;
}
