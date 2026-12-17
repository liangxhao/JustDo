import './composer-context.css';

import { ArrowsPointingInIcon, Cog6ToothIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useRef } from 'react';

import type { SessionView } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';

const copy = {
  zh: {
    title: '上下文用量', ratio: '已使用', used: '最近输入', limit: '窗口上限', unset: '未配置',
    unknown: '尚未报告', compact: '压缩上下文', settings: '设置上限', close: '关闭',
  },
  en: {
    title: 'Context usage', ratio: 'Used', used: 'Last input', limit: 'Window limit', unset: 'Not configured',
    unknown: 'Not reported', compact: 'Compact context', settings: 'Set window limit', close: 'Close',
  },
};

function ContextRing({ percent }: { percent?: number }) {
  return <svg className="composer-context-ring" aria-hidden="true" viewBox="0 0 40 40">
    <circle className="composer-context-track" cx="20" cy="20" r="17" />
    {percent !== undefined && percent > 0 && <circle className="composer-context-fill" cx="20" cy="20" r="17"
      strokeLinecap="round" pathLength="100" strokeDasharray={`${percent} 100`} />}
  </svg>;
}

export function ComposerContext({ usage, canCompact, onCompact, onModelSettings }: {
  usage: SessionView['contextUsage'];
  canCompact: boolean;
  onCompact(): void;
  onModelSettings?(): void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = panel.current!;
    popup.popover = 'auto';
    popup.setAttribute('autofocus', '');
    trigger.current!.popoverTargetElement = popup;
  }, []);

  const language = useLanguage();
  const t = copy[language];
  const contextWindow = usage?.estimatedWindow ? undefined : usage?.contextWindow;
  const usedTokens = usage?.usedTokens;
  const configured = contextWindow !== undefined;
  const percent = contextWindow && usedTokens !== undefined ? Math.min(100, 100 * usedTokens / contextWindow) : undefined;
  const format = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const ratio = percent === undefined ? undefined
    : percent > 0 && percent < 0.1 ? '<0.1%' : format.format(percent) + '%';

  return <div className="composer-context-meter">
    <button ref={trigger} id="composer-context-usage" type="button" title={t.title}
      aria-label={ratio ? t.title + ' · ' + ratio : t.title} aria-haspopup="dialog" aria-controls={id}
      data-context-used={usedTokens} data-context-limit={contextWindow} data-context-estimated={usage?.estimatedWindow}>
      <ContextRing percent={percent} />
    </button>
    <div ref={panel} id={id} className="composer-context-panel" role="dialog" aria-labelledby={id + '-title'} tabIndex={-1}>
      <header className="composer-context-heading">
        <h3 id={id + '-title'}>{t.title}</h3>
        <button className="composer-context-close" type="button" aria-label={t.close} onClick={() => panel.current?.hidePopover()}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </header>
      <div className="composer-context-overview" data-window-configured={configured}>
        {configured && <div className="composer-context-gauge">
          <ContextRing percent={percent} />
          <div><strong>{ratio ?? '—'}</strong><span>{ratio ? t.ratio : t.unknown}</span></div>
        </div>}
        <dl className="composer-context-stats">
          <div><dt>{t.used}</dt><dd>{usedTokens === undefined ? t.unknown : format.format(usedTokens)}</dd></div>
          <div><dt>{t.limit}</dt><dd>{contextWindow === undefined ? t.unset : format.format(contextWindow)}</dd></div>
        </dl>
      </div>
      <div className="composer-context-actions">
        {!configured && onModelSettings && <button type="button" className="composer-context-settings"
          onClick={() => { panel.current?.hidePopover(); onModelSettings(); }}>
          <Cog6ToothIcon aria-hidden="true" />{t.settings}
        </button>}
        <button id="composer-context-compact" className="composer-context-compact" type="button" disabled={!canCompact}
          onClick={() => { panel.current?.hidePopover(); onCompact(); }}>
          <ArrowsPointingInIcon aria-hidden="true" />{t.compact}
        </button>
      </div>
    </div>
  </div>;
}
