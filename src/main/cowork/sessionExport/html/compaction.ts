import { redactLogText } from '../../../../shared/diagnostics/redaction';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { type CompactionDisplay, formatCompactionLabel } from '../../../../shared/openclaw/compactionDisplay';

const copy = {
  zh: {
    coworkCompacted: '上下文已压缩',
    coworkCompactionInProgress: '正在压缩上下文…',
    coworkCompactFailure: '上下文压缩失败',
    coworkCompactAborted: '上下文压缩已取消',
    coworkCompactSkipped: '上下文压缩已跳过',
    coworkCompactNotNeeded: '无需压缩上下文',
    details: '查看压缩摘要',
  },
  en: {
    coworkCompacted: 'Context compacted',
    coworkCompactionInProgress: 'Compacting context…',
    coworkCompactFailure: 'Context compaction failed',
    coworkCompactAborted: 'Context compaction cancelled',
    coworkCompactSkipped: 'Context compaction skipped',
    coworkCompactNotNeeded: 'No context compaction needed',
    details: 'View compaction summary',
  },
};

function displayText(value: string | undefined): string {
  const text = value?.trim() ?? '';
  if (!text) return text;
  const masked = redactLogText(text);
  // Preserve existing spacing and JSON formatting unless a credential was masked.
  return /\[REDACTED(?: PRIVATE KEY)?\]/u.test(masked) ? masked : text;
}

export function renderSessionExportCompaction(display: CompactionDisplay, language: 'zh' | 'en'): string {
  const labels = copy[language];
  const label = escapeHtml(formatCompactionLabel(display, key => labels[key], language === 'zh' ? 'zh-CN' : 'en'));
  const summary = displayText(display.summary);
  const description = summary ? '' : displayText(display.description);
  const content = summary
    ? `<details class="compaction-details"><summary class="compaction-label" title="${escapeHtml(labels.details)}">${label}</summary>` +
      `<div class="compaction-summary">${escapeHtml(summary)}</div></details>`
    : `<div class="compaction-status"><span class="compaction-label">${label}</span>` +
      (description ? `<div class="compaction-description">${escapeHtml(description)}</div>` : '') + '</div>';
  return `<div class="compaction-divider">${content}</div>\n`;
}

export const sessionExportCompactionStyles = `
.compaction-divider {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-block: 10px;
  color: var(--secondary);
}
.compaction-divider::before, .compaction-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  margin-block-start: 9px;
  background: var(--border);
}
.compaction-details, .compaction-status { min-width: 0; max-width: min(720px, 80%); }
.compaction-status, .compaction-label { text-align: center; }
.compaction-label { font-size: 12px; user-select: none; }
.compaction-details > summary { cursor: pointer; }
.compaction-description, .compaction-summary { line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.compaction-description { margin-block-start: 4px; font-size: 12px; }
.compaction-summary {
  margin-block-start: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--raised);
  font-size: 13px;
}
`;
