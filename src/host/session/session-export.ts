import { Phase, type SessionView } from '../../shared/protocol.js';
import { type SessionExportDocument, SessionExportFormat } from '../../shared/cowork/session-export.js';

type Row = SessionView['messages'][number];
type Rows = readonly Row[];
type Language = 'zh' | 'en';

const labels = {
  zh: { user: '用户', assistant: '助手', thinking: '思考', tool: '工具', attachments: '附件', untitled: '新对话' },
  en: { user: 'User', assistant: 'Assistant', thinking: 'Thinking', tool: 'Tool', attachments: 'Attachments', untitled: 'New chat' },
};

// Keep untrusted message text literal, even if a tool returned HTML, a
// remote image or a Markdown closing fence.
function block(text: string) {
  let fence = '~~~';
  for (const [run] of text.matchAll(/~{3,}/g)) {
    if (run.length >= fence.length) fence = run + '~';
  }
  return fence + '\n' + text + '\n' + fence;
}

function timestamp(row: Row) {
  const date = new Date(row.timestamp ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function markdown(title: string, rows: Rows, language: Language) {
  const t = labels[language];
  const heading = title.replace(/\s+/g, ' ').replace(/[\\<>[\]*_!~]/g, '\\$&');
  const sections = ['# ' + heading];
  for (const row of rows) {
    const time = timestamp(row);
    sections.push('## ' + t[row.role] + (time ? ' · ' + time : ''));
    if (row.role === 'tool') sections.push(block([row.toolName, row.phase, row.args].filter(Boolean).join('\n')));
    if (row.text) sections.push(block(row.text));
    if (row.attachments?.length) sections.push(t.attachments, block(row.attachments.map(file => file.name).join('\n')));
  }
  return sections.join('\n\n') + '\n';
}

type JsonMessage = { role: 'user' | 'assistant'; content: string } |
  { role: 'assistant'; content: null; tool_calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[] } |
  { role: 'tool'; content: string; tool_call_id: string };

function jsonArguments(text: string) {
  try {
    const parsed: unknown = JSON.parse(text);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function json(rows: Rows, language: Language) {
  const messages: JsonMessage[] = [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.role === 'tool' && row.callId) counts.set(row.callId, (counts.get(row.callId) ?? 0) + 1);
  }
  for (const row of rows) {
    if (row.role === 'user' || row.role === 'assistant') {
      const attachments = row.attachments?.map(file => '[' + labels[language].attachments + ': ' + file.name + ']') ?? [];
      const content = [row.text, ...attachments].filter(Boolean).join('\n');
      if (content) messages.push({ role: row.role, content });
    } else if (row.role === 'tool' && row.callId && counts.get(row.callId) === 1 && row.toolName &&
      /^[A-Za-z0-9_-]{1,64}$/.test(row.toolName) && row.args && jsonArguments(row.args) &&
      (row.phase === Phase.Completed || row.phase === Phase.Failed)) {
      messages.push({ role: 'assistant', content: null, tool_calls: [{
        id: row.callId, type: 'function', function: { name: row.toolName, arguments: row.args },
      }] }, { role: 'tool', content: row.text, tool_call_id: row.callId });
    }
  }
  return JSON.stringify({ messages }, null, 2) + '\n';
}

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const styles = `
  :root { color-scheme: light dark; font: 16px/1.55 system-ui, sans-serif; }
  body { margin: 0; color: light-dark(#1d2026, #eee); background: light-dark(#f8f9fa, #181818); }
  main { max-width: 58rem; margin: auto; padding: 2rem 1rem; }
  h1 { font-size: 1.5rem; overflow-wrap: anywhere; margin: 0 0 2rem; }
  article, details { margin: 1rem 0; overflow-wrap: anywhere; }
  article { width: fit-content; max-width: 100%; }
  article.user { margin-left: auto; }
  article.user .body { padding: .6rem 1rem; border-radius: 1rem 1rem 0 1rem; background: light-dark(#e6ecfc, #26354e); }
  .body > :first-child { margin-top: 0; } .body > :last-child { margin-bottom: 0; }
  article footer { color: light-dark(#626b79, #aaa); font-size: .8rem; margin-top: .35rem; }
  article.user footer { text-align: right; }
  details { background: light-dark(#fff, #212121); border: 1px solid light-dark(#ddd, #3a3a3a); border-radius: .6rem; padding: .5rem .75rem; }
  summary { cursor: pointer; }
  pre, table { display: block; max-width: 100%; overflow: auto; }
  pre { background: light-dark(#edf0f5, #292929); border-radius: .5rem; padding: .65rem; }
  table { border-collapse: collapse; }
  td, th { padding: .25rem .5rem; border: 1px solid light-dark(#ddd, #505050); }
  .attachments { font-size: .85rem; }
`;

async function html(title: string, rows: Rows, language: Language) {
  const { default: MarkdownIt } = await import('markdown-it');
  // The exported document does not load URLs. Raw HTML, links and image sources
  // stay text, while ordinary Markdown formatting remains readable offline.
  const formatter = new MarkdownIt({ html: false, linkify: false, breaks: true }).disable(['link', 'image', 'autolink']);
  const t = labels[language];
  const messages = rows.map(row => {
    if (row.role === 'thinking' || row.role === 'tool') {
      const heading = [t[row.role], row.toolName, row.phase].filter(Boolean).join(' · ');
      const body = [row.args, row.text].flatMap(text => text ? ['<pre>' + escapeHtml(text) + '</pre>'] : []).join('');
      return '<details><summary>' + escapeHtml(heading) + '</summary>' + body + '</details>';
    }
    const names = row.attachments?.map(file => '<li>' + escapeHtml(file.name) + '</li>').join('');
    const attachments = names ? '<div class="attachments">' + t.attachments + '<ul>' + names + '</ul></div>' : '';
    const name = row.role === 'user' ? 'You' : row.model || 'Assistant';
    const time = timestamp(row);
    return '<article class="' + row.role + '"><div class="body">' + formatter.render(row.text) + attachments +
      '</div><footer>' + escapeHtml(name) + (time ? ' · <time datetime="' + time + '">' + time + '</time>' : '') + '</footer></article>';
  });
  return '<!doctype html>\n<html lang="' + (language === 'zh' ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">\n' +
    '<title>' + escapeHtml(title) + '</title><style>' + styles + '</style></head><body><main><h1>' + escapeHtml(title) + '</h1>\n' +
    messages.join('\n') + '\n</main></body></html>\n';
}

export async function exportConversation(title: string, rows: Rows, language: Language,
  format: SessionExportFormat = SessionExportFormat.Markdown): Promise<SessionExportDocument> {
  title ||= labels[language].untitled;
  const content = format === SessionExportFormat.Json ? json(rows, language) :
    format === SessionExportFormat.Html ? await html(title, rows, language) : markdown(title, rows, language);
  return { title, format, content };
}
