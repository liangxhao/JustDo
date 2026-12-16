import assert from 'node:assert/strict';
import { test } from 'node:test';

import MarkdownIt from 'markdown-it';
import { installMarkdownAutolinks } from '../../src/shared/markdown/autolinks.ts';

const parser = new MarkdownIt({ linkify: true });
installMarkdownAutolinks(parser.linkify);

test('a bare URL between strong markers ends before the following title', () => {
  const url = 'https://www.example.com/';
  assert.equal(parser.renderInline(`网页已打开：**${url}**（标题：Example Domain）`),
    `网页已打开：<strong><a href="${url}">${url}</a></strong>（标题：Example Domain）`);
});

test('addresses beside CJK punctuation keep separate destinations and visible prose', () => {
  assert.equal(parser.renderInline('参见 https://example.com/guide，http://example.org/help。稍后阅读。'),
    '参见 <a href="https://example.com/guide">https://example.com/guide</a>，' +
    '<a href="http://example.org/help">http://example.org/help</a>。稍后阅读。');
});

test('a file name and a domain without a protocol remain text', () => {
  assert.equal(parser.renderInline('README.md、www.example.com'), 'README.md、www.example.com');
});

test('an automatic link keeps nested ASCII parentheses, query and fragment', () => {
  const url = 'https://example.com/a(b(c)d)e?q=(x(y))#section';
  assert.equal(parser.renderInline(`参考（${url}）后续正文`), `参考（<a href="${url}">${url}</a>）后续正文`);
});

test('quotation marks and brackets surrounding a URL remain visible as prose', () => {
  const url = 'https://example.com/guide';
  for (const [left, right] of ['“”', '「」', '【】']) {
    assert.equal(parser.renderInline(`参考${left}${url}${right}继续`),
      `参考${left}<a href="${url}">${url}</a>${right}继续`);
  }
});

test('explicit links retain punctuation in the destination and code stays literal', () => {
  const path = 'https://example.com/中文（资料，示例）';
  assert.equal(parser.renderInline(`[说明](${path})`), `<a href="${encodeURI(path)}">说明</a>`);
  assert.equal(parser.renderInline('`https://example.com/path，正文`'), '<code>https://example.com/path，正文</code>');
});
