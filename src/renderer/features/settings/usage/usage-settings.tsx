import { ArrowPathIcon, BoltIcon, ChartBarIcon, ChatBubbleLeftRightIcon, CommandLineIcon } from '@heroicons/react/24/outline';
import { type CSSProperties, useEffect, useState } from 'react';

import { isUsageDays, usageDayOptions, type UsageDay, type UsageDays, type UsageSummary } from '@shared/app/application-settings.js';
import { Status } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import './usage-settings.css';

const copy = {
  zh: {
    description: '查看模型用量、会话活动和工具调用。', scope: '统计当前模型、助手和工作目录对应分区中的已保存会话。',
    range: '统计范围', last: (days: number) => `最近 ${days} 天`, refresh: '刷新', retry: '重试', loading: '正在统计用量…',
    unavailable: '暂时无法读取用量，请重试。', offline: '连接模型后可查看对应分区的用量。', partial: '部分会话或事件暂未计入。',
    tokens: '总 Token', sessions: '活跃会话', tools: '工具调用', cache: '缓存命中率', cacheHint: '缓存读取占总输入比例',
    active: '有用量的天数', toolKinds: '工具种类', trend: '用量趋势', breakdown: 'Token 构成', total: '总量', stacked: '分类型',
    input: '未缓存输入', output: '输出', cacheRead: '缓存读取', cacheWrite: '缓存写入', noUsage: '这个时段暂无模型用量报告。',
    activity: '用量热力图', average: '日均用量', peak: '单日峰值', prompts: '用户消息', steps: '模型回复步骤',
    errors: '出错轮次', attachments: '附件', models: '模型排行', ranking: '工具排行', empty: '暂无记录', reports: '已报告用量的步骤',
    pending: '点击刷新可查看最新保存的用量。',
  },
  en: {
    description: 'View model usage, chat activity and tool calls.', scope: 'Covers saved chats for the current model, assistant and working folder.',
    range: 'Date range', last: (days: number) => `Last ${days} days`, refresh: 'Refresh', retry: 'Retry', loading: 'Reading usage…',
    unavailable: 'Could not read usage. Try again.', offline: 'Connect a model to view usage for its profile.', partial: 'Some chats or events could not be included.',
    tokens: 'Total tokens', sessions: 'Active chats', tools: 'Tool calls', cache: 'Cache hit rate', cacheHint: 'Cache reads as a share of total input',
    active: 'Days with usage', toolKinds: 'Tool types', trend: 'Usage trend', breakdown: 'Token breakdown', total: 'Total', stacked: 'By type',
    input: 'Uncached input', output: 'Output', cacheRead: 'Cache reads', cacheWrite: 'Cache writes', noUsage: 'No model usage was reported for this period.',
    activity: 'Usage heatmap', average: 'Daily average', peak: 'Peak day', prompts: 'User messages', steps: 'Model response steps',
    errors: 'Failed turns', attachments: 'Attachments', models: 'Top models', ranking: 'Top tools', empty: 'No records yet', reports: 'Steps with reported usage',
    pending: 'Refresh to see the latest saved usage.',
  },
};

const colors = { input: '#34b981', output: '#a78bfa', cacheRead: '#60a5fa', cacheWrite: '#f5b64c' };
const tokenTypes = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
function value(row: UsageDay, type: typeof tokenTypes[number]) {
  return type === 'input' ? row.input - row.cacheRead - row.cacheWrite : row[type];
}
function total(row: UsageDay) { return row.input + row.output; }
const accent = (color: string) => ({ '--usage-accent': color }) as CSSProperties;

function Ranking({ heading, rows, color, format, empty }: {
  heading: string; rows: UsageSummary['models']; color: string; format(value: number): string; empty: string;
}) {
  return <section className="usage-panel" style={accent(color)}>
    <h2>{heading}</h2>
    {rows.length ? <ol className="usage-ranking">{rows.slice(0, 30).map(row => <li key={row.name}>
      <div><span>{row.name}</span><strong>{format(row.value)}</strong></div>
      <div className="usage-track" aria-hidden="true"><i style={{ width: (row.value / rows[0].value) * 100 + '%' }} /></div>
    </li>)}</ol> : <p className="usage-empty">{empty}</p>}
  </section>;
}

function Dashboard({ summary }: { summary: UsageSummary }) {
  const language = useLanguage();
  const t = copy[language];
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';
  const number = new Intl.NumberFormat(locale).format;
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format;
  const shortDate = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format;
  const dayLabel = (date: string) => shortDate(new Date(date + 'T00:00:00'));
  const [stacked, setStacked] = useState(true);
  const [selected, select] = useState('');
  const { days, activeSessions, models, tools } = summary;
  const activeDays = days.filter(row => total(row) > 0).length;
  const sum = (key: 'prompts' | 'steps' | 'reported' | 'errors' | 'toolCalls' | 'attachments' | 'input' | 'output' | 'cacheRead') =>
    days.reduce((n, row) => n + row[key], 0);
  const composition = tokenTypes.map(type => ({ type, amount: days.reduce((n, row) => n + value(row, type), 0) }));
  const tokens = sum('input') + sum('output');
  const promptTokens = sum('input');
  const peak = Math.max(0, ...days.map(total));
  const focused = days.find(row => row.date === selected);
  const showDate = (index: number) => index === days.length - 1 || index % (days.length > 15 ? 7 : days.length > 7 ? 3 : 1) === 0;
  const details = (row: UsageDay) => [row.date, number(total(row)) + ' token',
    ...tokenTypes.map(type => t[type] + ' ' + number(value(row, type)))].join(' · ');
  const metrics = [
    { label: t.tokens, icon: ChartBarIcon, color: colors.cacheRead, display: sum('reported') ? compact(tokens) : '—',
      id: 'usage-total', detail: sum('reported') ? number(tokens) + ' token' : t.noUsage },
    { label: t.sessions, icon: ChatBubbleLeftRightIcon, color: colors.output, display: number(activeSessions),
      detail: t.active + ' · ' + activeDays + ' / ' + days.length },
    { label: t.tools, icon: CommandLineIcon, color: colors.input, display: number(sum('toolCalls')),
      id: 'usage-tools', detail: t.toolKinds + ' · ' + number(tools.length) },
    { label: t.cache, icon: BoltIcon, color: colors.cacheWrite,
      display: promptTokens ? (sum('cacheRead') * 100 / promptTokens).toFixed(1) + '%' : '—', detail: t.cacheHint },
  ];
  return <div className="usage-dashboard">
    <div className="usage-metrics">{metrics.map(({ label, icon: Icon, color, display, id, detail }) =>
      <section className="usage-metric" key={label} style={accent(color)}>
        <div><span>{label}</span><Icon aria-hidden="true" /></div>
        <strong id={id} data-tokens={id === 'usage-total' ? tokens : undefined}>{display}</strong><p>{detail}</p>
      </section>)}</div>
    <section className="usage-panel">
      <header className="usage-section-heading"><div><h2>{t.trend}</h2>
        <p>{dayLabel(days[0].date)} – {dayLabel(days[days.length - 1].date)} · token</p></div>
        <div className="usage-segment" role="group" aria-label={t.trend}>
          <button type="button" aria-pressed={!stacked} onClick={() => setStacked(false)}>{t.total}</button>
          <button type="button" aria-pressed={stacked} onClick={() => setStacked(true)}>{t.stacked}</button>
        </div>
      </header>
      <div className="usage-chart" role="group" aria-label={t.trend}>
        <div className="usage-axis" aria-hidden="true"><span>{compact(peak)}</span><span>{compact(peak / 2)}</span><span>0</span></div>
        <div className="usage-plot">
          <div className="usage-grid" aria-hidden="true"><i /><i /><i /></div>
          {days.map((row, index) => <div className="usage-column" key={row.date}>
            <div className="usage-bar-slot"><button type="button" className="usage-bar" title={details(row)} aria-label={details(row)}
              aria-pressed={selected === row.date} data-date={row.date} onClick={() => select(selected === row.date ? '' : row.date)}>
              <span className="usage-bar-fill" aria-hidden="true"
                style={{ height: total(row) ? Math.max(1, total(row) / peak * 100) + '%' : 0 }}>
                {stacked && tokenTypes.filter(type => value(row, type) > 0).map(type =>
                  <span key={type} style={{ flex: value(row, type), background: colors[type] }} />)}
              </span>
            </button></div>
            <span className="usage-date" aria-hidden="true">{showDate(index) ? dayLabel(row.date) : ''}</span>
          </div>)}
          {!tokens && <p className="usage-chart-empty">{t.noUsage}</p>}
        </div>
      </div>
      <p className="usage-selected" role="status">{focused ? details(focused) : ''}</p>
      <div className="usage-composition">
        <h3>{t.breakdown}</h3>
        <div className="usage-composition-track" aria-hidden="true">{composition.map(({ type, amount }) =>
          <span key={type} style={{ flex: amount, background: colors[type] }} />)}</div>
        <dl className="usage-legend">{composition.map(({ type, amount }) =>
          <div key={type}><dt><i style={{ background: colors[type] }} />{t[type]}</dt>
            <dd>{number(amount)}{tokens ? ' · ' + (amount * 100 / tokens).toFixed(1) + '%' : ''}</dd></div>)}</dl>
      </div>
    </section>
    <section className="usage-panel">
      <h2>{t.activity}</h2>
      <div className="usage-heatmap">{days.map(row =>
        <div key={row.date} style={{ '--usage-level': peak ? total(row) / peak : 0 } as CSSProperties}
          title={details(row)}><span aria-hidden="true">{Number(row.date.slice(-2))}</span><span className="usage-sr">{details(row)}</span></div>)}</div>
      <p>{t.average} <strong>{compact(tokens / days.length)}</strong> · {t.peak} <strong>{compact(peak)}</strong></p>
    </section>
    <dl className="usage-secondary">
      <div><dt>{t.prompts}</dt><dd id="usage-prompts">{number(sum('prompts'))}</dd></div>
      <div><dt>{t.steps}</dt><dd>{number(sum('steps'))}</dd></div>
      <div><dt>{t.errors}</dt><dd>{number(sum('errors'))}</dd></div>
      <div><dt>{t.attachments}</dt><dd>{number(sum('attachments'))}</dd></div>
    </dl>
    <div className="usage-rankings">
      <Ranking heading={t.models} rows={models} color={colors.output} format={number} empty={t.empty} />
      <Ranking heading={t.ranking} rows={tools} color={colors.input} format={number} empty={t.empty} />
    </div>
    <p>{t.reports} {number(sum('reported'))} / {number(sum('steps'))}</p>
  </div>;
}

export function UsageSettings({ state }: { state: Snapshot }) {
  const t = copy[useLanguage()];
  const [days, setDays] = useState<UsageDays>(7);
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<UsageSummary | null>();
  const connected = !!state.sessionId && state.status !== Status.Starting;
  useEffect(() => {
    if (!connected) return;
    let current = true;
    setResult(undefined);
    void window.harness.application.usage(state.sessionId, days).then(summary => {
      if (current) setResult(summary);
    }, () => { if (current) setResult(null); });
    return () => { current = false; };
  }, [connected, days, revision, state.sessionId, state.runId]);
  const loading = connected && result === undefined;
  return <div id="usage-page">
    <header className="usage-toolbar">
      <div><p>{t.description}</p><p>{t.scope}</p></div>
      <div>
        <select id="usage-days" aria-label={t.range} value={days} onChange={event => {
          const next = Number(event.target.value);
          if (isUsageDays(next) && next !== days) { setResult(undefined); setDays(next); }
        }}>{usageDayOptions.map(days => <option key={days} value={days}>{t.last(days)}</option>)}</select>
        <button type="button" id="usage-refresh" title={t.refresh} aria-label={t.refresh} disabled={!connected || loading}
          onClick={() => { setResult(undefined); refresh(value => value + 1); }}><ArrowPathIcon aria-hidden="true" /></button>
      </div>
    </header>
    {!connected ? <p className="usage-panel" role="status">{t.offline}</p>
      : loading ? <p className="usage-panel" role="status">{t.loading}</p>
      : result ? <>{result.partial && <p className="usage-notice" role="status">{t.partial}</p>}
        {state.runId && <p className="usage-notice">{t.pending}</p>}<Dashboard summary={result} /></>
      : <div className="usage-panel usage-state"><p role="alert">{t.unavailable}</p>
        <button className="primary-action" type="button" onClick={() => refresh(value => value + 1)}>{t.retry}</button></div>}
  </div>;
}
