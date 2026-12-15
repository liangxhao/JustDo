import { useSyncExternalStore } from 'react';

import { getPreferences, subscribePreferences } from './rendererPreferences';

export const i18nService = {
  getLanguage: () => getPreferences().resolvedLanguage,
};

export function useLanguage() {
  return useSyncExternalStore(subscribePreferences, i18nService.getLanguage);
}
