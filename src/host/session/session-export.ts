import { randomUUID } from 'node:crypto';

import { Phase, type Attachment, type InlineAttachment, type SessionView } from '../../shared/protocol.js';
import {
  sessionExportDiagramLimit, sessionExportDiagramOpening, type SessionExportDiagram, type SessionExportDocument, SessionExportFormat,
} from '../../shared/cowork/session-export.js';
import { installMarkdownAutolinks } from '../../shared/markdown/autolinks.js';
import { escapeHtml } from '../../shared/markdown/escapeHtml.js';
import { readInlineRasterImage } from '../../shared/markdown/inline-image.js';
import { markdownDiagramWithinLimits } from '../../shared/markdown/mermaid.js';
import { installMarkdownRules, normalizeMarkdownFenceContent } from '../../shared/markdown/parser.js';

type Row = SessionView['messages'][number];
type Rows = readonly Row[];
type Language = 'zh' | 'en';

export type ExportAttachmentResolver = (messageId: string | number, index: number) => Promise<InlineAttachment | undefined>;

interface ExportConversationOptions {
  attachments?: ExportAttachmentResolver;
}

const labels = {
  zh: { user: '用户', assistant: '助手', thinking: '思考', tool: '工具', attachments: '附件', untitled: '新对话', details: '查看详情',
    image: '图片', diagramSource: '查看 Mermaid 源码' },
  en: { user: 'User', assistant: 'Assistant', thinking: 'Thinking', tool: 'Tool', attachments: 'Attachments', untitled: 'New chat',
    details: 'Show details', image: 'Image', diagramSource: 'View Mermaid source' },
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

function shareableLink(value: string | null) {
  if (!value) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return;
  const host = url.hostname.replace(/\.$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '[::1]' || host === '0.0.0.0') return;
  return url.href;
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
  pre, .table-scroll { max-width: 100%; overflow: auto; }
  pre { background: light-dark(#edf0f5, #292929); border-radius: .5rem; padding: .65rem; }
  table { border-collapse: collapse; width: max-content; min-width: 100%; }
  td, th { padding: .25rem .5rem; border: 1px solid light-dark(#ddd, #505050); }
  .body a { color: light-dark(#1656a9, #8eb5ff); }
  .body .contains-task-list { list-style: none; }
  .body .task-list-item-checkbox { margin-inline: 0 .4em; }
  .body .table-scroll { margin-block: .9em; }
  .markdown-disclosure { margin-block: .5em; }
  .markdown-box-drawing-diagram { white-space: pre; overflow: auto; font-family: monospace; }
  .code-block { background: light-dark(#edf0f5, #292929); border-radius: .5rem; margin-block: .75rem; }
  .code-block pre { margin: 0; }
  .code-language { padding: .5rem .65rem 0; font-size: .8rem; font-weight: 600; }
  .hljs-comment, .hljs-quote { color: light-dark(#57606a, #a4adb8); }
  .hljs-keyword, .hljs-selector-tag { color: light-dark(#a12545, #ff91a3); }
  .hljs-string, .hljs-regexp { color: light-dark(#0d6547, #a4dda9); }
  .hljs-number, .hljs-literal { color: light-dark(#1d559f, #9dcbff); }
  .hljs-title, .hljs-built_in, .hljs-type { color: light-dark(#6944a4, #d1adff); }
  .attachments { font-size: .85rem; }
  .inline-image { display: block; max-width: min(200px, 100%); max-height: 200px; margin: 2px 0; border-radius: 8px; object-fit: contain; }
  .export-diagram { margin: 1rem 0; min-width: 0; }
  .export-diagram > img { display: block; max-width: 100%; height: auto; background: #fff; border-radius: .5rem; }
`;

async function html(title: string, rows: Rows, language: Language,
  resolveAttachment: ExportAttachmentResolver | undefined, diagrams: SessionExportDiagram[]) {
  const [{ default: MarkdownIt }, { default: texmath }, katex, { highlightCode }] = await Promise.all([
    import('markdown-it'), import('markdown-it-texmath'), import('katex'), import('../../shared/markdown/codeHighlighting.js'),
  ]);
  const t = labels[language];
  const formatter = new MarkdownIt({ html: false, linkify: true, breaks: true });
  const validateLink = formatter.validateLink.bind(formatter);
  formatter.validateLink = url => validateLink(url) || readInlineRasterImage(url) !== undefined;
  installMarkdownAutolinks(formatter.linkify);
  installMarkdownRules(formatter);
  formatter.use(texmath, {
    engine: katex, delimiters: ['dollars', 'brackets'],
    katexOptions: { output: 'mathml', trust: false, throwOnError: false, maxExpand: 200, maxSize: 20 },
  });
  formatter.renderer.rules.link_open = (tokens, index, _options, env: { links: boolean[] }) => {
    const href = shareableLink(tokens[index].attrGet('href'));
    env.links.push(!!href);
    return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">` : '<span>';
  };
  formatter.renderer.rules.link_close = (_tokens, _index, _options, env: { links: boolean[] }) =>
    env.links.pop() ? '</a>' : '</span>';
  formatter.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const label = renderer.renderInlineAsText(token.children ?? [], options, env) || t.image;
    const source = readInlineRasterImage(token.attrGet('src'));
    if (source) return `<img class="inline-image" src="${escapeHtml(source)}" alt="${escapeHtml(label)}" loading="lazy">`;
    return '<span class="attachment">' + escapeHtml(label) + '</span>';
  };
  formatter.renderer.rules.table_open = () => '<div class="table-scroll" tabindex="0"><table>';
  formatter.renderer.rules.table_close = () => '</table></div>\n';
  formatter.renderer.rules.fence = (tokens, index) => {
    const { content, info } = tokens[index];
    const language = info.trim().split(/\s+/u)[0];
    const source = normalizeMarkdownFenceContent(content, language);
    const code = source.length <= 32_000 ? highlightCode(source, language) : escapeHtml(source);
    const label = language ? '<div class="code-language">' + escapeHtml(language) + '</div>' : '';
    const block = `<div class="code-block">${label}<pre><code>${code}</code></pre></div>\n`;
    if (language.toLowerCase() !== 'mermaid' || diagrams.length >= sessionExportDiagramLimit ||
        !markdownDiagramWithinLimits(content)) return block;
    const placeholder = randomUUID();
    diagrams.push({ placeholder, source: content });
    return `<figure class="export-diagram">${sessionExportDiagramOpening(placeholder)}` +
      `<summary>${t.diagramSource}</summary>${block}</details></figure>\n`;
  };
  let fileBudget = 32;
  let attachmentBudget = 8 * 1024 * 1024;
  async function formatAttachment(file: Attachment, messageId: string | number, index: number) {
    const label = escapeHtml(file.name);
    if (!resolveAttachment || !fileBudget || !attachmentBudget) return label;
    fileBudget--;
    const upload = await resolveAttachment(messageId, index).catch(() => undefined);
    if (!upload || upload.name !== file.name || upload.mediaType !== file.mediaType) return label;
    let markup: string;
    if (upload.mediaType === 'text/plain') {
      const bytes = Buffer.byteLength(upload.data);
      if (bytes > 4 * 1024 * 1024 || Math.ceil(bytes / 3) * 4 > attachmentBudget) return label;
      const name = escapeHtml(file.name.replace(/[\\/\p{Cc}]/gu, '_'));
      const data = Buffer.from(upload.data, 'utf8').toString('base64');
      markup = `<a href="data:text/plain;charset=utf-8;base64,${data}" download="${name}">${label}</a>`;
    } else {
      const data = readInlineRasterImage(`data:${upload.mediaType};base64,${upload.data}`);
      if (!data) return label;
      markup = `<img class="inline-image" src="${data}" alt="${label}" loading="lazy">${label}`;
    }
    const bytes = Buffer.byteLength(markup);
    if (bytes > attachmentBudget) return label;
    attachmentBudget -= bytes;
    return markup;
  }
  async function formatAttachments(id: string | number, files: readonly Attachment[]) {
    const items: string[] = [];
    for (const [index, file] of files.entries()) items.push('<li>' + await formatAttachment(file, id, index) + '</li>');
    return '<div class="attachments">' + t.attachments + '<ul>' + items.join('') + '</ul></div>';
  }
  const messages: string[] = [];
  for (const row of rows) {
    if (row.role === 'thinking' || row.role === 'tool') {
      const heading = [t[row.role], row.toolName, row.phase].filter(Boolean).join(' · ');
      const body = [row.args, row.text].flatMap(text => text ? ['<pre>' + escapeHtml(text) + '</pre>'] : []).join('');
      const screenshot = row.browserScreenshot;
      const attachment = screenshot ? await formatAttachments(screenshot.seq, [screenshot.file]) : '';
      messages.push('<details><summary>' + escapeHtml(heading) + '</summary>' + body + attachment + '</details>');
      continue;
    }
    const attachments = row.attachments?.length ? await formatAttachments(row.id, row.attachments) : '';
    const name = row.role === 'user' ? 'You' : row.model || 'Assistant';
    const time = timestamp(row);
    const body = row.text.length > 40_000 ? '<pre>' + escapeHtml(row.text) + '</pre>' :
      formatter.render(row.text, { allowDetails: true, detailsLabel: t.details, links: [] });
    messages.push('<article class="' + row.role + '"><div class="body">' + body + attachments +
      '</div><footer>' + escapeHtml(name) + (time ? ' · <time datetime="' + time + '">' + time + '</time>' : '') + '</footer></article>');
  }
  return '<!doctype html>\n<html lang="' + (language === 'zh' ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">\n' +
    '<title>' + escapeHtml(title) + '</title><style>' + styles + '</style></head><body><main><h1>' + escapeHtml(title) + '</h1>\n' +
    messages.join('\n') + '\n</main></body></html>\n';
}

export async function exportConversation(title: string, rows: Rows, language: Language,
  format: SessionExportFormat = SessionExportFormat.Markdown, options: ExportConversationOptions = {}): Promise<SessionExportDocument> {
  const displayTitle = title || labels[language].untitled;
  const diagrams: SessionExportDiagram[] = [];
  const content = format === SessionExportFormat.Json ? json(rows, language) :
    format === SessionExportFormat.Html ? await html(displayTitle, rows, language, options.attachments, diagrams)
      : markdown(displayTitle, rows, language);
  return { title, displayTitle, format, content, ...(diagrams.length && { diagrams }) };
}
