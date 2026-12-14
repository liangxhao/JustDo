import { CheckIcon, ChevronDownIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { ModelInfo } from '../protocol.js';
import { useLanguage } from './i18n';
import './composer-model-picker.css';

const labels = {
  zh: { choose: '切换模型', empty: '未配置模型', setup: '请先在设置中配置模型', readOnly: '由启动配置指定' },
  en: { choose: 'Switch model', empty: 'No model configured', setup: 'Please configure models in settings first', readOnly: 'Set by the launch configuration' },
};

const inset = 8;
const gap = 4;
const options = '[role=menuitemradio]';

export function ComposerModelPicker({ model, disabled, choose }: {
  model: ModelInfo;
  disabled: boolean;
  choose(id: string): void;
}) {
  const t = labels[useLanguage()];
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const groups = model.providers.filter(provider => provider.enabled && provider.models.some(entry => entry.enabled));
  const current = model.providers.flatMap(provider => provider.models).find(entry => entry.id === model.activeId);
  const label = current?.name || model.model || t.choose;
  const expanded = open && !disabled && !model.fromEnv && groups.length > 0;

  useLayoutEffect(() => {
    if (!expanded) {
      setOpen(false);
      return;
    }
    const button = trigger.current!;
    const popup = menu.current!;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      if (!anchor.width || !anchor.height) {
        setOpen(false);
        return;
      }
      const above = Math.max(0, anchor.top - gap - inset);
      const below = Math.max(0, window.innerHeight - anchor.bottom - gap - inset);
      const height = Math.min(272, popup.scrollHeight + popup.offsetHeight - popup.clientHeight);
      const up = above >= Math.min(height, below);
      popup.style.left = Math.max(inset, Math.min(anchor.right - popup.offsetWidth,
        window.innerWidth - popup.offsetWidth - inset)) + 'px';
      popup.style.top = up ? 'auto' : anchor.bottom + gap + 'px';
      popup.style.bottom = up ? window.innerHeight - anchor.top + gap + 'px' : 'auto';
      popup.style.maxHeight = Math.min(272, up ? above : below) + 'px';
    };
    place();
    (popup.querySelector<HTMLElement>('[aria-checked=true]') ?? popup.querySelector<HTMLElement>(options))?.focus();
    const resize = new ResizeObserver(place);
    resize.observe(button);
    resize.observe(popup);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target) && !popup.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      resize.disconnect();
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [expanded]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  if (model.fromEnv) return <span className="composer-model-label" title={t.readOnly}><bdi>{label}</bdi></span>;
  if (!groups.length) return <span className="composer-model-label composer-model-empty" role="status" title={t.setup}>
    <ExclamationTriangleIcon aria-hidden="true" /><bdi>{t.empty}</bdi>
  </span>;
  return <div className="composer-model">
    <button ref={trigger} type="button" id="composer-model-picker" disabled={disabled} title={label}
      aria-label={t.choose + ' · ' + label} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={() => setOpen(current => !current)}
      onKeyDown={event => {
        if (!expanded && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          setOpen(true);
        }
      }}>
      <span dir="rtl"><bdi>{label}</bdi></span><ChevronDownIcon aria-hidden="true" />
    </button>
    {expanded && createPortal(<div ref={menu} className="composer-model-menu" id={id} role="menu" aria-label={t.choose}
      onKeyDown={event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(options));
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % rows.length
          : event.key === 'ArrowUp' ? (index + rows.length - 1) % rows.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault();
        rows[next].focus();
      }}>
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
