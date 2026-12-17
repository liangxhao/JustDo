import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import texmath from 'markdown-it-texmath';
import * as katex from 'katex';

import { browserLinkAddress } from '@shared/network/browser-link.js';
import { browserRecordingReference } from '@shared/browser/recording-reference.js';
import { installMarkdownAutolinks } from '@shared/markdown/autolinks.js';
import { highlightCode } from '@shared/markdown/codeHighlighting.js';
import { readInlineRasterImage } from '@shared/markdown/inline-image.js';
import { installMarkdownRules } from '@shared/markdown/parser.js';
import { isMarkdownFenceClose } from '@shared/markdown/streaming.js';
import type { Reference } from '../composer/references';
import { relativeFile } from './file-links';
import { installMessageFileLinks, messageFileTarget, workspaceMarkdownPath } from './markdown-file-links';
import { parseMessageFileDestination } from './markdown-file-paths';
import { installMessageReferences } from './message-references';

export type MarkdownReader =
  | { kind: 'code'; identity: string; source: string; language: string; complete: boolean }
  | { kind: 'table'; html: string };

interface MarkdownOptions {
  workspace?: string;
  webLinks?: boolean;
  userMessage?: boolean;
  openReferences?: boolean;
  allowDetails?: boolean;
  detailsLabel: string;
  imageLabel: string;
  rich?: boolean;
  streaming?: boolean;
  streamingDetails?: boolean;
  lineOffset?: number;
}

export const chatMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight: highlightCode });
installMarkdownAutolinks(chatMarkdown.linkify);
installMarkdownRules(chatMarkdown);
installMessageFileLinks(chatMarkdown);
installMessageReferences(chatMarkdown);
chatMarkdown.use(texmath, {
  engine: katex,
  delimiters: ['dollars', 'brackets'],
  katexOptions: { trust: false, throwOnError: false, maxExpand: 500, maxSize: 30, strict: 'ignore' },
});
const validateLink = chatMarkdown.validateLink;
chatMarkdown.validateLink = url => validateLink(url) || readInlineRasterImage(url) !== undefined;

const escape = chatMarkdown.utils.escapeHtml;

function pathButton(path: string, suffix?: string) {
  return '<button type="button" data-file-path="' + escape(path) + '" title="' + escape(path) + '"' +
    (suffix ? ' data-file-suffix="' + escape(suffix) + '"' : '') + '>';
}

chatMarkdown.renderer.rules.link_open = (tokens, index, _options, env) => {
  const token = tokens[index];
  const url = token.attrGet('href') ?? '';
  const relative = !!url && !/^(?:[?#/]|[a-z][a-z\d+.-]*:)/i.test(url);
  const relativeDestination = relative && !url.startsWith('./') && !url.startsWith('../') ? './' + url : url;
  const reference = messageFileTarget(token) ??
    (relative ? parseMessageFileDestination(relativeDestination, relativeDestination) : undefined);
  const workspace = env.workspace;
  let path = env.userMessage && url.startsWith('./') ? browserRecordingReference(url.slice(2))?.path : undefined;
  if (!path && reference) path = workspaceMarkdownPath(workspace, reference);
  else if (!path && workspace && relative && !/%(?:2f|5c)|[?#]/i.test(url)) {
    try { path = relativeFile(workspace, decodeURIComponent(url)); } catch { /* Invalid URL. */ }
  }
  const address = env.webLinks && browserLinkAddress(url);
  env.link = path || address ? 'button' : 'span';
  if (path) return pathButton(path, reference?.navigationSuffix);
  if (address) {
    const safe = escape(address);
    return '<button type="button" data-web-url="' + safe + '" title="' + safe + '">';
  }
  const label = reference?.target ?? url;
  return '<span class="chat-link" title="' + escape(label) + '">';
};
chatMarkdown.renderer.rules.link_close = (_tokens, _index, _options, env) => {
  const close = '</' + env.link + '>';
  env.link = undefined;
  return close;
};

const inlineCode = chatMarkdown.renderer.rules.code_inline!;
chatMarkdown.renderer.rules.code_inline = (tokens, index, options, env, renderer) => {
  const code = inlineCode(tokens, index, options, env, renderer);
  if (env.link || !env.workspace) return code;
  const token = tokens[index];
  const reference = messageFileTarget(token);
  const path = reference ? workspaceMarkdownPath(env.workspace, reference) :
    /(?:[\\/]|\.[a-z0-9]{1,12}(?:[:#]\S+)?$)/i.test(token.content) && relativeFile(env.workspace, token.content);
  return path ? pathButton(path, reference?.navigationSuffix) + code + '</button>' : code;
};

chatMarkdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const source = readInlineRasterImage(token.attrGet('src'));
  const label = renderer.renderInlineAsText(token.children ?? [], options, env);
  if (!env.rich || env.link || !source) return escape(label);
  return '<button type="button" class="markdown-inline-image" data-markdown-image title="' + escape(env.imageLabel) +
    '"><img src="' + escape(source) + '" alt="' + escape(label || env.imageLabel) + '"></button>';
};

for (const type of ['fence', 'code_block'] as const) {
  const original = chatMarkdown.renderer.rules[type]!;
  chatMarkdown.renderer.rules[type] = (tokens, index, options, env, renderer) => {
    if (!env.rich) return original(tokens, index, options, env, renderer);
    const token = tokens[index];
    const language = token.info.trim().split(/\s+/u, 1)[0].toLowerCase();
    const end = token.map && env.sourceLines?.[token.map[1] - 1];
    const complete = !env.streaming || language !== 'mermaid' || Boolean(end && isMarkdownFenceClose(end, token.markup));
    const identity = (env.lineOffset ?? 0) + (token.map?.[0] ?? index) + ':' + language;
    const slot = env.readers.push({ kind: 'code', identity, source: token.content, language, complete }) - 1;
    return '<div data-markdown-reader="' + slot + '"></div>\n';
  };
}

export function renderChatMarkdown(text: string, options: MarkdownOptions) {
  const readers: MarkdownReader[] = [];
  const references = options.userMessage ? [] as Reference[] : undefined;
  const env = { ...options, readers, references, sourceLines: options.streaming ? text.split('\n') : undefined };
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(chatMarkdown.render(text, env), {
    FORBID_TAGS: ['iframe', 'object', 'script', 'style', 'form'],
  }).trimEnd();
  if (options.rich) {
    for (const table of template.content.querySelectorAll('table')) {
      const slot = readers.push({ kind: 'table', html: table.outerHTML }) - 1;
      const placeholder = document.createElement('div');
      placeholder.dataset.markdownReader = String(slot);
      table.replaceWith(placeholder);
    }
  }
  return { html: template.innerHTML, readers, references };
}
