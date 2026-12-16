import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';
import MarkdownIt from 'markdown-it';

const { outputFiles } = await build({
  stdin: {
    contents: "export * from './src/shared/markdown/parser.ts'; export * from './src/shared/markdown/streaming.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  bundle: true, format: 'esm', platform: 'node', packages: 'external', write: false,
});
const url = new URL('?markdown-rules', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const {
  installMarkdownRules, isMarkdownFenceClose, markdownParseLimit, normalizeMarkdownFenceContent, streamingMarkdownParts,
} = await import(url);
hook.deregister();

const chat = new MarkdownIt({ breaks: true, html: false });
installMarkdownRules(chat);
const detailEnvironment = { allowDetails: true, detailsLabel: '详情' };

test('quoted strong text preserves inline code and CJK adjacency', () => {
  assert.equal(chat.renderInline('**"use `"**` now"**这种'), '<strong>&quot;use <code>&quot;**</code> now&quot;</strong>这种');
  assert.equal(chat.renderInline('`**"xxxx"**这种`'), '<code>**&quot;xxxx&quot;**这种</code>');
  assert.equal(chat.renderInline('**"xxxx"**bar'), '**&quot;xxxx&quot;**bar');
});

test('quoted strong text inside an explicit link keeps one destination', () => {
  const linked = new MarkdownIt({ linkify: true });
  installMarkdownRules(linked);
  const source = '[**"https://example.org"**之后](https://example.com)';
  assert.equal(linked.renderInline(source), '<a href="https://example.com"><strong>&quot;https://example.org&quot;</strong>之后</a>');
});

test('multiline and chained dividers leave ordinary Setext headings intact', () => {
  const insideQuote = '> ---\n> 前文\n> ---\n> 后文';
  assert.match(chat.render(insideQuote), /<blockquote>\n<hr>\n<p>前文<\/p>\n<hr>\n<p>后文<\/p>/u);
  assert.match(chat.render('第一行\n第二行\n---\n之后'), /<p>第一行<br>\n第二行<\/p>\n<hr>\n<p>之后<\/p>/u);
  assert.equal(chat.render('标题\n---'), '<h2>标题</h2>\n');
});

test('disabled task checkboxes apply only to parsed list items', () => {
  const markup = chat.render('- [ ] 待办\n- [x] 已完成\n  - [X] 子项\n\n段落 [x] 文字');
  assert.equal((markup.match(/type="checkbox" disabled/g) ?? []).length, 3);
  assert.equal((markup.match(/type="checkbox" disabled checked/g) ?? []).length, 2);
  assert.match(markup, /<p>段落 \[x\] 文字<\/p>/u);
  assert.doesNotMatch(chat.render('- `[x] code`'), /checkbox/u);
});

test('unfenced box drawings preserve source spacing and escape markup', () => {
  const markup = chat.render('前文\n┌───────┐\n│  <x>  │\n└───────┘\n后文');
  assert.equal(markup, '<p>前文</p>\n<div class="markdown-box-drawing-diagram">┌───────┐\n│  &lt;x&gt;  │\n└───────┘</div>\n<p>后文</p>\n');
  assert.doesNotMatch(chat.render('前文包含 ┌ 字符。'), /markdown-box-drawing-diagram/u);
});

test('Markdown fence display restores escaped inner fences without touching other languages', () => {
  const source = 'before\n  ' + '\\`'.repeat(3) + '\ncontent\n' + '\\\\`'.repeat(4) + '\n';
  assert.equal(normalizeMarkdownFenceContent(source, 'md'), 'before\n  ```\ncontent\n````\n');
  assert.equal(normalizeMarkdownFenceContent(source, 'ts'), source);
});

test('chat disclosures admit only scoped structure and preserve code examples', () => {
  const source = '<details open>\n<summary>**内容**</summary>\n\n' +
    '`literal </details>`\n\n<details onclick="unexpected()">不会生成控件</details>\n\n</details>';
  const markup = chat.render(source, detailEnvironment);
  assert.match(markup, /<details class="markdown-disclosure" data-markdown-detail="0:0" open>\n?<summary><strong>内容<\/strong><\/summary>/u);
  assert.match(markup, /<code>literal &lt;\/details&gt;<\/code>/u);
  assert.equal((markup.match(/<details class=/g) ?? []).length, 1);
  assert.doesNotMatch(markup, /<details onclick=/u);
  assert.doesNotMatch(chat.render(source), /<details/u);
});

test('native HTML preview is retained and isolated from opted-in disclosures', () => {
  const base = new MarkdownIt({ html: true });
  const preview = new MarkdownIt({ html: true });
  installMarkdownRules(preview);
  const source = '<details open title="原生"><summary>原生摘要</summary>\n<div>原生内容</div>\n</details>';
  const environment = { ...detailEnvironment };
  assert.match(preview.render('<details>\n\n文本\n\n</details>', environment), /<summary>详情<\/summary>/u);
  environment.allowDetails = false;
  assert.equal(preview.render(source, environment), base.render(source));
});

test('streaming tails retain incomplete syntax and resume normal rendering once ready', () => {
  const prelude = '已完成。\n\n';
  const pending = prelude + '[还没有目标](';
  assert.deepEqual(streamingMarkdownParts(pending, chat), {
    stable: prelude, tail: '[还没有目标](', tailMode: 'plain', streamingDetails: false,
  });
  assert.equal(streamingMarkdownParts(prelude + '```py', chat).tailMode, 'plain');
  assert.equal(streamingMarkdownParts(prelude + '```py\nprint(1)', chat).tailMode, 'markdown');
  assert.equal(streamingMarkdownParts(prelude + '```mermaid\nflowchart TD', chat).tailMode, 'plain');
  const closed = prelude + '```mermaid\nflowchart TD\n```\n';
  assert.equal(streamingMarkdownParts(closed + '后续', chat).stable, closed);
  assert.equal(isMarkdownFenceClose('> ````', '```'), true);
  assert.equal(isMarkdownFenceClose('```text', '```'), false);
});

test('streaming retains inferred disclosure identities across stable and tail sections', () => {
  const prefix = '前面。\n\n';
  const source = prefix + '<details>\n<summary>展开中';
  const parts = streamingMarkdownParts(source, chat, true);
  assert.equal(parts.stable, prefix);
  assert.equal(parts.tailMode, 'markdown');
  const tailMarkup = chat.render(parts.tail, { ...detailEnvironment, streamingDetails: parts.streamingDetails, lineOffset: 2 });
  assert.match(tailMarkup, /data-markdown-detail="2:0"/u);
  assert.match(tailMarkup, /<summary>展开中<\/summary>/u);
  assert.match(chat.render(source + '</summary>\n\n正文\n\n</details>', detailEnvironment), /data-markdown-detail="2:0"/u);
});

test('oversized streaming content stays complete and literal', () => {
  const text = '<details>\n' + '字'.repeat(markdownParseLimit + 1);
  assert.deepEqual(streamingMarkdownParts(text, chat, true), {
    stable: '', tail: text, tailMode: 'plain', streamingDetails: false,
  });
});
