import type { HistorySessionBinding } from '@shared/app/startup/history';

import { i18nService } from '@/services/i18n';

export default function RestoredHistoryNotice({
  binding,
}: {
  binding?: HistorySessionBinding;
}) {
  if (binding?.availability !== 'missing') return null;
  return (
    <aside
      className="mx-4 my-2 rounded-xl border border-border bg-surface-raised p-3 text-xs leading-5 text-secondary"
      role="status"
    >
      <p>{i18nService.t('startupHistoryUnavailable')}</p>
    </aside>
  );
}
