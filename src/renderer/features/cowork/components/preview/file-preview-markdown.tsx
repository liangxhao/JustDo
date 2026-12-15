import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import MarkdownIt from 'markdown-it';
import texmath from 'markdown-it-texmath';
import * as katex from 'katex';

import { webAddress } from '@shared/browser/browser.js';
import { CopyButton, MermaidDiagram } from '@/features/cowork/components/chat/markdown';
import { useLanguage } from '@/services/i18n';

const allowed = {
  ALLOWED_TAGS: [
    'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
    'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'kbd', 'li', 'mark', 'ol',
    'input', 'p', 'pre', 's', 'samp', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
    'section', 'eq', 'eqn', 'math', 'annotation', 'menclose', 'merror', 'mfenced', 'mfrac', 'mi', 'mmultiscripts',
    'mn', 'mo', 'mover', 'mpadded', 'mphantom', 'mprescripts', 'mroot', 'mrow', 'ms', 'mspace', 'msqrt', 'mstyle',
    'msub', 'msubsup', 'msup', 'mtable', 'mtd', 'mtext', 'mtr', 'munder', 'munderover', 'none', 'semantics',
  ],
  ALLOWED_ATTR: [
    'align', 'alt', 'checked', 'class', 'colspan', 'disabled', 'height', 'href', 'id', 'name', 'rowspan', 'src',
    'start', 'title', 'type', 'width', 'open', 'valign', 'encoding', 'display', 'mathvariant', 'displaystyle', 'stretchy',
    'fence', 'separator', 'depth', 'notation', 'scriptlevel', 'columnalign', 'rowalign',
  ],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

const limits = { text: 140000, images: 48, diagrams: 24, code: 48, workers: 3 };
const parser = new MarkdownIt({
  html: true,
  linkify: true,
  highlight: (source, language) => source.length < 64000 && hljs.getLanguage(language)
    ? hljs.highlight(source, { language, ignoreIllegals: true }).value : '',
});
parser.use(texmath, {
  engine: katex, delimiters: ['dollars', 'brackets'],
  katexOptions: { output: 'mathml', trust: false, throwOnError: false, maxExpand: 500, maxSize: 30, strict: 'ignore' },
});

function linkedPath(documentPath: string, href: string) {
  const unescaped = href.split(/[?#]/, 1)[0];
  let decoded: string;
  try { decoded = decodeURIComponent(unescaped); } catch { return; }
  if (!decoded || decoded.length > 4096 || /^(?:[/\\]|[a-z][a-z\d+.-]*:)/i.test(decoded) ||
      /[\p{Cc}<>:"|?*\\]/u.test(decoded)) return;

  const parts = documentPath.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.length ? parts.join('/') : undefined;
}

type Link = { path: string } | { url: string } | { anchor: string };

function destination(path: string, href: string): Link | undefined {
  if (href.startsWith('#')) {
    try { return { anchor: decodeURIComponent(href.slice(1)) }; } catch { return; }
  }
  const url = webAddress(href);
  if (url) return { url };
  const file = linkedPath(path, href);
  if (file) return { path: file };
}

function documentMarkup(text: string, path: string) {
  const document = window.document;
  const template = document.createElement('template');
  if (text.length > limits.text) {
    return { html: '<pre>' + parser.utils.escapeHtml(text) + '</pre>', images: [], links: [], diagrams: [], codeBlocks: [] };
  }
  const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  const body = frontmatter ? text.slice(frontmatter[0].length) : text;
  const head = frontmatter ? '<pre><code class="language-yaml">' + parser.utils.escapeHtml(frontmatter[1]) + '</code></pre>' : '';
  // Normalize and sanitize within inert template content before any renderer node can fetch a URL.
  template.innerHTML = head + parser.render(body);
  const fragment = template.content;
  fragment.replaceChildren(DOMPurify.sanitize(fragment, { ...allowed, RETURN_DOM_FRAGMENT: true }));
  for (const input of fragment.querySelectorAll('input')) {
    if (input.type === 'checkbox') input.disabled = true;
    else input.remove();
  }
  for (const entry of fragment.querySelectorAll('li')) {
    const host = entry.firstElementChild?.tagName === 'P' ? entry.firstElementChild : entry;
    const first = host.firstChild;
    const task = first?.nodeType === Node.TEXT_NODE && /^\[([xX ])\]\s/.exec(first.textContent ?? '');
    if (!task || !first) continue;
    first.textContent = (first.textContent ?? '').slice(task[0].length);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.disabled = true;
    if (task[1].toLowerCase() === 'x') checkbox.defaultChecked = true;
    entry.classList.add('file-markdown-task');
    host.prepend(checkbox, ' ');
  }
  for (const node of fragment.querySelectorAll('[class]')) {
    const names = [...node.classList].filter(name => /^(?:hljs(?:-[\w-]+)?|language-[a-z0-9_+-]+)$/i.test(name));
    if (names.length) node.setAttribute('class', names.join(' '));
    else node.removeAttribute('class');
  }
  const anchors = new Map<string, number>();
  for (const node of fragment.querySelectorAll<HTMLElement>('[id], [name], h1, h2, h3, h4, h5, h6')) {
    const explicit = node.getAttribute('id') || node.getAttribute('name');
    const slug = node.textContent?.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/g, '-');
    node.removeAttribute('id');
    node.removeAttribute('name');
    if (explicit) {
      node.dataset.fileAnchor = explicit;
    } else if (slug) {
      const count = anchors.get(slug) ?? 0;
      anchors.set(slug, count + 1);
      node.dataset.fileAnchor = count ? slug + '-' + count : slug;
    }
  }

  const links: Link[] = [];
  for (const anchor of fragment.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const link = destination(path, anchor.getAttribute('href') ?? '');
    anchor.removeAttribute('href');
    if (!link) continue;
    // Navigation always goes through the app and the current workspace lease.
    anchor.setAttribute('href', '#');
    anchor.dataset.fileLink = String(links.push(link) - 1);
  }

  const images: string[] = [];
  for (const image of fragment.querySelectorAll<HTMLImageElement>('img')) {
    const source = image.getAttribute('src');
    image.removeAttribute('src');
    if (!source) continue;
    if (/^data:image\/(?:png|apng|jpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[a-z0-9+/]+={0,2}$/i.test(source)) {
      image.setAttribute('src', source);
    } else if (!/^data:/i.test(source) && images.length < limits.images) {
      image.dataset.fileImage = String(images.push(source) - 1);
    }
  }

  const diagrams: string[] = [];
  for (const code of fragment.querySelectorAll('pre > code.language-mermaid')) {
    if (diagrams.length >= limits.diagrams || !code.textContent || !code.parentElement) continue;
    const host = document.createElement('div');
    host.className = 'file-markdown-diagram';
    host.dataset.fileDiagram = String(diagrams.push(code.textContent) - 1);
    code.parentElement.replaceWith(host);
  }
  const codeBlocks: string[] = [];
  for (const code of fragment.querySelectorAll('pre > code')) {
    const pre = code.parentElement;
    if (!pre || !code.textContent || codeBlocks.length >= limits.code) continue;
    const holder = document.createElement('div');
    holder.className = 'file-markdown-code';
    const toolbar = document.createElement('div');
    toolbar.className = 'file-preview-tools';
    const badge = document.createElement('span');
    badge.textContent = [...code.classList].find(name => name.startsWith('language-'))?.slice(9) ?? '';
    toolbar.append(badge);
    toolbar.dataset.fileCode = String(codeBlocks.push(code.textContent) - 1);
    pre.replaceWith(holder);
    holder.append(toolbar, pre);
  }
  return { html: template.innerHTML, links, images, diagrams, codeBlocks };
}

function Diagram({ source }: { source: string }) {
  const zh = useLanguage() === 'zh';
  const [preview, setPreview] = useState(true);
  return <>
    <div className="file-preview-tools">
      <span>Mermaid</span>
      <button type="button" aria-pressed={!preview} onClick={() => setPreview(!preview)}>
        {preview ? (zh ? '源码' : 'Source') : (zh ? '图表' : 'Diagram')}
      </button>
      <CopyButton text={source} />
    </div>
    {preview ? <MermaidDiagram source={source} /> : <pre><code>{source}</code></pre>}
  </>;
}

export function FileMarkdown({ text, workspace, path, active, onOpenFile, onOpenUrl }: {
  text: string; workspace: string; path: string; active: boolean;
  onOpenFile(path: string): void; onOpenUrl?(url: string): void;
}) {
  const zh = useLanguage() === 'zh';
  const article = useRef<HTMLElement>(null);
  const { html, links, images, diagrams, codeBlocks } = useMemo(() => documentMarkup(text, path), [text, path]);
  const [targets, setTargets] = useState<HTMLElement[]>([]);

  useEffect(() => {
    setTargets(Array.from(article.current?.querySelectorAll<HTMLElement>('[data-file-diagram], [data-file-code]') ?? []));
  }, [html]);

  useEffect(() => {
    if (!active || !article.current || !images.length) return;
    const elements = [...article.current.querySelectorAll<HTMLImageElement>('[data-file-image]:not([src])')];
    let current = true;
    let next = 0;
    async function load() {
      while (current && next < elements.length) {
        const node = elements[next++];
        const source = images[Number(node.dataset.fileImage)];
        const url = await window.harness.files.previewImage(workspace, path, source).catch(() => null);
        if (!current || !url || !node.isConnected) continue;
        node.src = url;
      }
    }
    for (let i = 0; i < Math.min(limits.workers, elements.length); i++) void load();
    return () => { current = false; };
  }, [active, images, path, workspace]);

  function open(event: MouseEvent<HTMLElement>) {
    const node = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-file-link]') : undefined;
    if (!node) return;
    event.preventDefault();
    const link = links[Number(node.dataset.fileLink)];
    if (!link) return;
    if ('anchor' in link) {
      if (!link.anchor) article.current?.scrollIntoView({ block: 'start' });
      else [...(article.current?.querySelectorAll<HTMLElement>('[data-file-anchor]') ?? [])]
        .find(item => item.dataset.fileAnchor === link.anchor)?.scrollIntoView({ block: 'start' });
    } else if ('path' in link) {
      onOpenFile(link.path);
    } else {
      onOpenUrl?.(link.url);
    }
  }

  return <>
    <article ref={article} id="file-markdown" className="file-markdown" aria-label={zh ? 'Markdown 预览' : 'Markdown preview'}
      onClick={open} onAuxClick={event => { if (event.button === 1) open(event); }}
      dangerouslySetInnerHTML={{ __html: html }} />
    {active && targets.filter(node => article.current?.contains(node)).map((node, index) => createPortal(
      node.dataset.fileDiagram !== undefined
        ? <Diagram source={diagrams[Number(node.dataset.fileDiagram)]} />
        : <CopyButton text={codeBlocks[Number(node.dataset.fileCode)]} />,
      node, index,
    ))}
  </>;
}
