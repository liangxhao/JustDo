import { type ReactNode, useState } from 'react';

import type { RuntimeSettingsFocus } from '@shared/agents/runtime-settings.js';
import type { ModelInfo } from '@shared/protocol.js';
import { RuntimeSettings } from '@/features/settings/runtime/runtime-settings';
import { useLanguage } from '@/services/i18n';
import { PluginDetail } from '../shared/plugin-hub';
import { ComputerSettings } from './computer-settings';
import type { ComputerSettingsControl } from './useComputerSettings';
import type { WebSearchSettingsControl } from './useWebSearchSettings';
import { WebSearchSettingsPanel } from './WebSearchSettingsPanel';
import './builtin-plugin-settings.css';

export type BuiltinPluginSettingsId = RuntimeSettingsFocus | 'web-search' | 'computer';

const copy = {
  zh: { title: '扩展设置', discard: '放弃尚未保存的扩展设置？' },
  en: { title: 'Extension settings', discard: 'Discard unsaved extension settings?' },
};

export function BuiltinPluginSettingsDialog({ id, title, icon, busy, model, computer, computerUnavailable, webSearch, onClose }: {
  id: BuiltinPluginSettingsId; title: string; icon: ReactNode; busy: boolean; model?: ModelInfo;
  computer: ComputerSettingsControl; computerUnavailable?: true; webSearch: WebSearchSettingsControl; onClose(): void;
}) {
  const t = copy[useLanguage()];
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const working = saving || (id === 'computer' && computer.saving) || (id === 'web-search' && webSearch.saving);
  function close() {
    if (!working && (!dirty || window.confirm(t.discard))) onClose();
  }

  return <PluginDetail className="builtin-plugin-settings" title={title + ' · ' + t.title}
    tone="violet" icon={icon} busy={working} onClose={close}
    actions={id !== 'computer' && <div className="builtin-plugin-settings-actions" ref={setFooter} />}>
    <div className="settings-body builtin-plugin-settings-content">
      {id === 'computer' ? <ComputerSettings busy={busy} control={computer} lock={setSaving} unavailable={computerUnavailable} /> :
        id === 'web-search' ? <WebSearchSettingsPanel busy={busy && webSearch.settings?.enabled !== false}
          footer={footer} editing={setDirty} control={webSearch} /> :
        <RuntimeSettings scope={id} busy={busy} footer={footer} editing={setDirty} lock={setSaving} model={model} />}
    </div>
  </PluginDetail>;
}
