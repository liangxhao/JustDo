import katex from 'katex';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import taskLists from 'markdown-it-task-lists';
import texmath from 'markdown-it-texmath';

import { installChatAutolinks } from '../../../../shared/markdown/chatAutolinks';
import { highlightCode } from '../../../../shared/markdown/codeHighlighting';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { sessionExportDownloadAttributes } from './attachmentCards';
import { prepareSessionExportDiagram, type SessionExportDiagram } from './diagram';
import { installMarkdownDetails } from './markdownDetails';
import {
  attachmentIdentity,
  type AttachmentPresentation,
  claimAttachmentDownload,
  passivePreviewKind,
  readSessionExportInlineImage,
  type ResolvedExportAttachment,
} from './media';

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
const MAX_MARKDOWN_CHARS = 40_000;
const MAX_DIAGRAM_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGE_DIAGRAM_BYTES = 8 * 1024 * 1024;

type MarkdownEnvironment = {
  detailsLabel: string;
  links: boolean[];
  image: string;
  diagrams?: ReadonlyMap<Token, SessionExportDiagram>;
  diagramLabels?: { image: string; source: string };
  attachments?: { presentation: AttachmentPresentation; sources: ReadonlyMap<Token, ResolvedExportAttachment> };
};

installChatAutolinks(markdown.linkify);
installMarkdownDetails(markdown, {
  fallbackLabel: (env: MarkdownEnvironment) => env.detailsLabel,
});
markdown.use(taskLists, { enabled: false, label: false });
markdown.use(texmath, {
  engine: katex,
  delimiters: ['dollars', 'brackets'],
  katexOptions: { output: 'mathml', trust: false, throwOnError: false, maxExpand: 200, maxSize: 20 },
});

function shareableLink(value: string | null): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/u, '');
    if (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username && !url.password &&
      host !== 'localhost' && !host.endsWith('.localhost') &&
      !host.startsWith('127.') && host !== '[::1]' && host !== '0.0.0.0'
    ) return url.href;
  } catch {
    // A relative or local link has no recipient-side target.
  }
}

export function openAttachmentLink(href: string, className?: 'attachment' | 'image-download'): string {
  const css = className ? ` class="${className}"` : '';
  return `<a${css} ${sessionExportDownloadAttributes(href)}>`;
}

markdown.validateLink = () => true;
markdown.renderer.rules.link_open = (tokens, index, _options, env: MarkdownEnvironment) => {
  const asset = env.attachments?.sources.get(tokens[index]);
  if (asset && env.attachments) {
    const open = claimAttachmentDownload(env.attachments.presentation, asset);
    env.links.push(open);
    if (!open) return '<span>';
    return openAttachmentLink(asset.href);
  }
  const href = shareableLink(tokens[index].attrGet('href'));
  env.links.push(Boolean(href));
  return href
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">`
    : '<span>';
};
markdown.renderer.rules.link_close = (_tokens, _index, _options, env: MarkdownEnvironment) =>
  env.links.pop() ? '</a>' : '</span>';
markdown.renderer.rules.image = (tokens, index, options, env: MarkdownEnvironment, renderer) => {
  const token = tokens[index];
  const label = renderer.renderInlineAsText(token.children ?? [], options, env) || env.image;
  const asset = env.attachments?.sources.get(token);
  const presentation = env.attachments?.presentation;
  const source = asset && passivePreviewKind(asset.filename, asset.mimeType) === 'image'
    ? asset.href
    : readSessionExportInlineImage(token.attrGet('src') ?? '');
  if (asset && presentation) {
    const identity = attachmentIdentity(asset);
    if (source && presentation.previews.has(identity)) return '';
    if (source) presentation.previews.add(identity);
    const preview = source
      ? `<img class="inline-image" src="${escapeHtml(source)}" alt="${escapeHtml(label)}" loading="lazy">`
      : escapeHtml(label);
    if (env.links.includes(true) || !claimAttachmentDownload(presentation, asset)) return source ? preview : '';
    return `${openAttachmentLink(asset.href, source ? 'image-download' : 'attachment')}${preview}</a>`;
  }
  return source
    ? `<img class="inline-image" src="${escapeHtml(source)}" alt="${escapeHtml(label)}" loading="lazy">`
    : `<span class="attachment">${escapeHtml(label)}</span>`;
};
markdown.renderer.rules.table_open = () => '<div class="table-scroll" tabindex="0"><table>';
markdown.renderer.rules.table_close = () => '</table></div>\n';
const fenceLanguage = (token: Token): string => token.info.trim().split(/\s+/u)[0];

markdown.renderer.rules.fence = (tokens, index, _options, env: MarkdownEnvironment) => {
  const token = tokens[index];
  const { content } = token;
  const language = fenceLanguage(token);
  const body = content.length <= 32_000 ? highlightCode(content, language) : escapeHtml(content);
  const header = language ? `<div class="code-language">${escapeHtml(language)}</div>` : '';
  const code = `<div class="code-block">${header}<pre><code>${body}</code></pre></div>\n`;
  const diagram = env.diagrams?.get(token);
  if (!diagram) return code;
  const label = escapeHtml(env.diagramLabels?.image ?? env.image);
  const drawing = 'svg' in diagram
    ? `<div class="diagram-svg" role="img" aria-label="${label}">${diagram.svg}</div>`
    : `<img class="diagram-image" src="${diagram.imageUrl}" alt="${label}" loading="lazy">`;
  return `<figure class="diagram">${drawing}` +
    `<details class="markdown-disclosure diagram-source"><summary>` +
    `${escapeHtml(env.diagramLabels?.source ?? env.detailsLabel)}</summary>` +
    `${code}</details></figure>\n`;
};
markdown.renderer.rules.code_block = (tokens, index) =>
  `<div class="code-block"><pre><code>${escapeHtml(tokens[index].content)}</code></pre></div>\n`;

export function renderSessionExportMarkdown(text: string, imageLabel: string, detailsLabel: string): string {
  // Preserve large recovered rows without running an unbounded parse in Main.
  if (text.length > MAX_MARKDOWN_CHARS) return `<pre class="literal">${escapeHtml(text)}</pre>`;
  const env: MarkdownEnvironment = { detailsLabel, links: [], image: imageLabel };
  return markdown.render(text, env);
}

export async function renderSessionExportMarkdownWithDiagrams(
  text: string,
  imageLabel: string,
  detailsLabel: string,
  renderDiagram: ((source: string) => Promise<string | undefined>) | undefined,
  diagramLabels?: MarkdownEnvironment['diagramLabels'],
  attachments?: AttachmentPresentation,
): Promise<string> {
  if (text.length > MAX_MARKDOWN_CHARS) return renderSessionExportMarkdown(text, imageLabel, detailsLabel);
  const diagrams = new Map<Token, SessionExportDiagram>();
  const env: MarkdownEnvironment = { detailsLabel, links: [], image: imageLabel, diagrams, diagramLabels };
  const tokens = markdown.parse(text, env);
  if (attachments?.resolve) {
    const sources = new Map<Token, ResolvedExportAttachment>();
    for (const token of tokens) {
      for (const child of token.children ?? []) {
        const source = child.type === 'link_open' ? child.attrGet('href') : child.type === 'image' ? child.attrGet('src') : null;
        if (!source || source.startsWith('#') || shareableLink(source)) continue;
        const asset = await attachments.resolve(source, { sourceType: 'markdown' });
        if (asset) sources.set(child, asset);
      }
    }
    env.attachments = { presentation: attachments, sources };
  }
  let remainingBytes = MAX_MESSAGE_DIAGRAM_BYTES;

  for (const token of tokens) {
    if (!renderDiagram || !remainingBytes) break;
    if (token.type !== 'fence' || fenceLanguage(token).toLowerCase() !== 'mermaid' || !token.content.trim()) continue;
    let svg: string | undefined;
    try {
      svg = await renderDiagram(token.content);
    } catch {
      continue;
    }
    const diagram = prepareSessionExportDiagram(svg, Math.min(MAX_DIAGRAM_BYTES, remainingBytes));
    if (!diagram) continue;
    diagrams.set(token, diagram);
    remainingBytes -= diagram.bytes;
  }

  return markdown.renderer.render(tokens, markdown.options, env);
}
