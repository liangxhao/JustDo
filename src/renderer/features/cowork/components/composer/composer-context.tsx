import type { SessionView } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';

const copy = {
  zh: { title: '上下文用量', used: '最近输入', limit: '窗口上限', estimate: '估算上限', unknown: '尚未报告' },
  en: { title: 'Context usage', used: 'Last input', limit: 'Window limit', estimate: 'Estimated limit', unknown: 'Not reported' },
};

function compactTokens(tokens: number, format: Intl.NumberFormat) {
  if (tokens >= 1_000_000) return format.format(tokens / 1_000_000) + 'M';
  if (tokens >= 1000) return format.format(tokens / 1000) + 'k';
  return format.format(tokens);
}

export function ComposerContext({ usage }: { usage: SessionView['contextUsage'] }) {
  const language = useLanguage();
  const t = copy[language];
  const { contextWindow, usedTokens, estimatedWindow } = usage ?? {};
  const percent = contextWindow && usedTokens !== undefined ? Math.min(100, 100 * usedTokens / contextWindow) : undefined;
  const format = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const ratio = percent === undefined ? undefined
    : (estimatedWindow ? '~' : '') + (percent > 0 && percent < 0.1 ? '<0.1' : format.format(percent)) + '%';
  const used = usedTokens === undefined ? t.unknown : compactTokens(usedTokens, format);
  const limit = contextWindow === undefined ? t.unknown : compactTokens(contextWindow, format);
  const limitLabel = estimatedWindow ? t.estimate : t.limit;
  const accessible = [t.title, ratio, t.used + ' ' + used, limitLabel + ' ' + limit].filter(Boolean).join(' · ');

  return <div className="composer-context-meter">
    <span id="composer-context-usage" tabIndex={0} role="img" aria-label={accessible}
      data-context-used={usedTokens} data-context-limit={contextWindow} data-context-estimated={estimatedWindow}>
      <svg aria-hidden="true" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".2" />
        {percent !== undefined && percent > 0 && <circle className="composer-context-fill" cx="10" cy="10" r="7"
          fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="100"
          strokeDasharray={`${percent} 100`} />}
      </svg>
    </span>
    <div className="composer-context-tooltip" aria-hidden="true">
      <div><strong>{t.title}</strong>{ratio && <span>{ratio}</span>}</div>
      {percent !== undefined && <div className="composer-context-bar"><i style={{ width: percent + '%' }} /></div>}
      <dl><div><dt>{t.used}</dt><dd>{used}</dd></div><div><dt>{limitLabel}</dt><dd>{limit}</dd></div></dl>
    </div>
  </div>;
}
