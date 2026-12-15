import { CheckIcon, ChevronDownIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useId } from 'react';
import { createPortal } from 'react-dom';

import type { ModelInfo } from '@shared/protocol.js';
import { useComposerMenu } from './composer-menu';
import { useLanguage } from '@/services/i18n';
import './composer-model-picker.css';

const labels = {
  zh: { choose: '切换模型', empty: '未配置模型', setup: '请先在设置中配置模型', readOnly: '由启动配置指定' },
  en: { choose: 'Switch model', empty: 'No model configured', setup: 'Please configure models in settings first', readOnly: 'Set by the launch configuration' },
};

export function ComposerModelPicker({ model, disabled, choose }: {
  model: ModelInfo;
  disabled: boolean;
  choose(id: string): void;
}) {
  const t = labels[useLanguage()];
  const id = useId();
  const groups = model.providers.filter(provider => provider.enabled && provider.models.some(entry => entry.enabled));
  const current = model.providers.flatMap(provider => provider.models).find(entry => entry.id === model.activeId);
  const label = current?.name || model.model || t.choose;
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } =
    useComposerMenu(!disabled && !model.fromEnv && groups.length > 0);
  if (model.fromEnv) return <span className="composer-model-label" title={t.readOnly}><bdi>{label}</bdi></span>;
  if (!groups.length) return <span className="composer-model-label composer-model-empty" role="status" title={t.setup}>
    <ExclamationTriangleIcon aria-hidden="true" /><bdi>{t.empty}</bdi>
  </span>;
  return <div className="composer-model">
    <button ref={trigger} type="button" id="composer-model-picker" disabled={disabled} title={label}
      aria-label={t.choose + ' · ' + label} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={toggle} onKeyDown={triggerKey}>
      <span dir="rtl"><bdi>{label}</bdi></span><ChevronDownIcon aria-hidden="true" />
    </button>
    {expanded && createPortal(<div ref={menu} className="composer-menu composer-model-menu" id={id} role="menu"
      aria-label={t.choose} onKeyDown={menuKey}>
      {groups.map(provider => <div className="composer-model-group" key={provider.id} role="group" aria-label={provider.name}>
        <div className="composer-model-provider" title={provider.name}>{provider.name}</div>
        {provider.models.filter(entry => entry.enabled).map(entry => {
          const selected = entry.id === model.activeId;
          return <button key={entry.id} type="button" role="menuitemradio" tabIndex={-1} aria-checked={selected}
            data-composer-model={entry.id} title={entry.name || entry.model} onClick={() => {
              close();
              if (!selected) choose(entry.id);
            }}>
            <span>{entry.name || entry.model}</span>
            <i aria-hidden="true">{selected && <CheckIcon />}</i>
          </button>;
        })}
      </div>)}
    </div>, document.body)}
  </div>;
}
