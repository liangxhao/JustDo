import { createContext, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { FileScope, relativeFile } from './file-links';
import { CheckIcon, ClipboardIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import texmath from 'markdown-it-texmath';
import * as katex from 'katex';
import 'katex/dist/katex.min.css';
import hljs from 'highlight.js/lib/common';
import { useLanguage } from '@/services/i18n';
import { getSavedPreferences, usePreferences } from '@/services/rendererPreferences';
import { browserLinkAddress, localHtmlNavigationSuffix } from '@shared/browser/browser-link.js';

export const WebLinkScope = createContext(false);

const labels = {
  zh: { copy: '复制', copied: '已复制', failed: '复制失败' },
  en: { copy: 'Copy', copied: 'Copied', failed: 'Copy failed' },
};

export function CopyButton({ text, floating = false }: { text: string; floating?: boolean }) {
  const [status, setStatus] = useState<keyof typeof labels.zh>('copy');
  const label = labels[useLanguage()][status];
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const Icon = status === 'copy' ? ClipboardIcon : status === 'copied' ? CheckIcon : ExclamationTriangleIcon;
  return (
    <button type="button" title={label} aria-label={label} data-copy-state={status}
      className={floating ? 'chat-copy chat-message-copy' : 'chat-copy'} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('copied');
      } catch {
        setStatus('failed');
      }
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setStatus('copy'), 1800);
    }}>
      {floating && status === 'copy' ? <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect width="14" height="14" x="8" y="8" rx="2" />
        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
      </svg> : <Icon width={15} height={15} />}
    </button>
  );
}

function highlight(text: string, language: string) {
  if (language && text.length < 64000 && hljs.getLanguage(language)) {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  }
  return '';
}

export function CodeText({ text, language }: { text: string; language: string }) {
  const highlighted = highlight(text, language);
  return highlighted ? <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{text}</code>;
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight });
md.use(texmath, {
  engine: katex,
  delimiters: ['dollars', 'brackets'],
  katexOptions: { trust: false, throwOnError: false, maxExpand: 500, maxSize: 30, strict: 'ignore' },
});
// Remote links are inert unless the containing chat explicitly handles a user click.
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
function pathButton(path: string, suffix?: string) {
  const safe = md.utils.escapeHtml(path);
  return '<button type="button" data-file-path="' + safe + '" title="' + safe + '"' +
    (suffix ? ' data-file-suffix="' + md.utils.escapeHtml(suffix) + '"' : '') + '>';
}
md.renderer.rules.link_open = (tokens, i, _options, env) => {
  const url = tokens[i].attrGet('href') ?? '';
  let path: string | undefined;
  let suffix: string | undefined;
  try {
    const html = /^([^?#]+\.(?:html?|xhtml))([?#].*)$/iu.exec(url);
    suffix = localHtmlNavigationSuffix(html?.[2]);
    path = relativeFile(env.workspace, decodeURIComponent(suffix && html ? html[1] : url));
  } catch { /* Invalid URL. */ }
  const address = env.webLinks && browserLinkAddress(url);
  env.link = path || address ? 'button' : 'span';
  if (path) return pathButton(path, suffix);
  if (address) {
    const safe = md.utils.escapeHtml(address);
    return '<button type="button" data-web-url="' + safe + '" title="' + safe + '">';
  }
  return '<span class="chat-link" title="' + md.utils.escapeHtml(url) + '">';
};
md.renderer.rules.link_close = (_tokens, _i, _options, env) => {
  const close = '</' + env.link + '>';
  env.link = undefined;
  return close;
};
const inlineCode = md.renderer.rules.code_inline!;
md.renderer.rules.code_inline = (tokens, i, options, env, renderer) => {
  const code = inlineCode(tokens, i, options, env, renderer);
  const source = tokens[i].content;
  const path = !env.link && /(?:[\\/]|\.[a-z0-9]{1,12}(?:[:#]\S+)?$)/i.test(source) && relativeFile(env.workspace, source);
  return path ? pathButton(path) + code + '</button>' : code;
};
md.renderer.rules.text = (tokens, i, _options, env) => {
  const text = tokens[i].content;
  const escape = md.utils.escapeHtml;
  if (!env.workspace || env.link || !text.includes('.')) return escape(text);
  // Only infer standalone filenames or paths with a directory. Explicit links
  // and inline code above also work for filenames containing spaces.
  const trimmed = text.trim();
  let html = '';
  let from = 0;
  for (const hit of text.matchAll(/[^\s"'“”‘’，。、；：！？（）()<>[\]{},;!?]+/gu)) {
    const label = hit[0].replace(/\.$/, '');
    if ((label !== trimmed && !/[\\/]/.test(label)) || !/\.[a-z][a-z0-9]{0,11}(?:#L\d+|:\d+(?::\d+)?)?$/i.test(label)) continue;
    const path = relativeFile(env.workspace, label);
    if (!path) continue;
    html += escape(text.slice(from, hit.index)) + pathButton(path) + escape(label) + '</button>';
    from = hit.index + label.length;
  }
  return html + escape(text.slice(from));
};

let chartId = 0;
export function MermaidDiagram({ source }: { source: string }) {
  const zh = useLanguage() === 'zh';
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let disposed = false;
    async function render() {
      const { default: mermaid } = await import('mermaid');
      if (disposed) return;
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict',
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'default',
        flowchart: { htmlLabels: false },
      });
      // Keep even a syntax-error drawing out of the document after rendering.
      const host = document.createElement('div');
      host.style.cssText = 'position: fixed; visibility: hidden; pointer-events: none;';
      document.body.append(host);
      const { svg } = await mermaid.render('chart-' + ++chartId, source, host).finally(() => host.remove());
      if (disposed) return;
      const safe = DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['script', 'foreignObject', 'image', 'use', 'animate', 'animateTransform', 'set'],
      });
      setUrl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safe));
    }
    void render().catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; };
  }, [source]);
  if (error) return <p role="alert">{zh ? '无法绘制图表，请查看源码。' : 'Unable to render chart. Check the source.'}</p>;
  return url ? <img alt={zh ? '图表' : 'Diagram'} src={url} /> : <p>{zh ? '绘制中…' : 'Rendering…'}</p>;
}

const CodeBlock = memo(function CodeBlock({ source, language, complete }: {
  source: string;
  language: string;
  complete: boolean;
}) {
  const { wrapCode, resolvedLanguage } = usePreferences();
  const savedWrap = getSavedPreferences().wrapCode;
  const zh = resolvedLanguage === 'zh';
  const [override, setWrap] = useState<boolean>();
  useEffect(() => setWrap(undefined), [savedWrap]);
  const wrap = wrapCode !== savedWrap ? wrapCode : override ?? savedWrap;
  const [preview, setPreview] = useState(false);
  const chart = language === 'mermaid' && complete;
  return (
    <div className="chat-code">
      <div className="chat-code__header">
        <span>{language || 'text'}</span>
        {chart && (
          <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>
            {preview ? (zh ? '源码' : 'Source') : (zh ? '图表' : 'Diagram')}
          </button>
        )}
        {!preview && (
          <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            {zh ? '换行' : 'Wrap'}
          </button>
        )}
        <CopyButton text={source} />
      </div>
      {preview && chart ? <MermaidDiagram source={source} /> : (
        <pre className={wrap ? 'chat-pre--wrap' : undefined}>
          <CodeText text={source} language={language} />
        </pre>
      )}
    </div>
  );
});

function safeMarkup(html: string) {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['img', 'iframe', 'object', 'script', 'style', 'form'],
  });
}

function markdown(text: string, streaming: boolean, workspace: string | undefined, webLinks: boolean) {
  const env = { workspace, webLinks };
  const tokens = md.parse(text, env);
  const nodes: ReactNode[] = [];
  let start = 0;
  function append(end: number) {
    if (start === end) return;
    const html = md.renderer.render(tokens.slice(start, end), md.options, env);
    const safe = safeMarkup(html);
    nodes.push(<div className="chat-markdown" key={start} dangerouslySetInnerHTML={{ __html: safe }} />);
  }
  for (const [index, token] of tokens.entries()) {
    if (token.level || (token.type !== 'fence' && token.type !== 'code_block')) continue;
    append(index);
    const language = token.info.trim().split(/\s+/)[0].toLowerCase();
    nodes.push(<CodeBlock key={index} language={language} source={token.content}
      complete={!streaming || index < tokens.length - 1} />);
    start = index + 1;
  }
  append(tokens.length);
  return nodes;
}

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
  const workspace = useContext(FileScope);
  const webLinks = useContext(WebLinkScope);
  try {
    return <>{markdown(text, streaming, workspace, webLinks)}</>;
  } catch {
    return <div className="chat-plain">{text}</div>;
  }
});

export const ThinkingMarkdown = memo(function ThinkingMarkdown({ text }: { text: string }) {
  if (text.length <= 40000) {
    try {
      const safe = safeMarkup(md.render(text, {}));
      return <div className="chat-markdown" dangerouslySetInnerHTML={{ __html: safe }} />;
    } catch { /* Display the original text if formatting fails. */ }
  }
  return <div className="chat-plain">{text}</div>;
});
