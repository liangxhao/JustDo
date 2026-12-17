import { useEffect, useState } from 'react';

import type { ApplicationInfo } from '@shared/app/application-settings.js';

export function useApplicationInfo() {
  const [info, setInfo] = useState<ApplicationInfo | null>();
  useEffect(() => {
    let current = true;
    void window.harness.application.info().catch(() => null).then(result => {
      if (current) setInfo(result);
    });
    return () => { current = false; };
  }, []);
  return info;
}
