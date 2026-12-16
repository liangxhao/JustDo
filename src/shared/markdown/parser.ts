import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

import { installMarkdownDetails } from './details.js';

export const boxDrawingStart = /^[ \t]*[┌╔].*[┐╗][ \t]*$/u;
export const boxDrawingEnd = /^[ \t]*[└╚].*[┘╝][ \t]*$/u;
const cjkScriptStart = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const strongQuotePairs: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '“': '”',
  '‘': '’',
  '「': '」',
  '『': '』',
  '«': '»',
  '‹': '›',
};

export function normalizeMarkdownFenceContent(text: string, lang: string): string {
  const language = lang.trim().toLowerCase();
  if (language !== 'markdown' && language !== 'md') return text;

  return text.replace(/^([ \t]{0,3})((?:\\+`){3,})([ \t]*)$/gm, (_line, indent, fence, suffix) =>
    indent + fence.replace(/\\/g, '') + suffix);
}

export function hasCompleteBoxDrawingFrame(text: string): boolean {
  let hasTopBorder = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!hasTopBorder) {
      hasTopBorder = boxDrawingStart.test(line);
    } else if (boxDrawingEnd.test(line)) {
      return true;
    }
  }
  return false;
}

function findQuotedStrongClosingMarker(source: string, searchStart: number, closingQuote: string): number {
  const closingMarker = closingQuote + '**';
  let position = searchStart;
  while (position < source.length) {
    if (source[position] === '\\') {
      position += 2;
      continue;
    }
    if (source[position] === '`') {
      const openerStart = position;
      while (source[position] === '`') position += 1;
      const openerLength = position - openerStart;
      let runStart = source.indexOf('`', position);
      while (runStart !== -1) {
        let runEnd = runStart + 1;
        while (source[runEnd] === '`') runEnd += 1;
        if (runEnd - runStart === openerLength) {
          position = runEnd;
          break;
        }
        runStart = source.indexOf('`', runEnd);
      }
      if (runStart === -1) position = openerStart + openerLength;
      continue;
    }
    if (source.startsWith(closingMarker, position)) return position;
    position += 1;
  }
  return -1;
}

export function installMarkdownRules(md: MarkdownIt) {
  installMarkdownDetails(md, env => typeof env.detailsLabel === 'string' ? env.detailsLabel : 'Details');

  // Preserve regular Setext headings. The same marker after multiline prose
  // or in a chain of dividers is a separator.
  md.core.ruler.after('block', 'setext_divider', state => {
    const sourceLines = state.src.split('\n');
    const tokens: Token[] = [];
    for (let index = 0; index < state.tokens.length; index += 1) {
      const opening = state.tokens[index];
      const content = state.tokens[index + 1];
      const closing = state.tokens[index + 2];
      if (opening.type !== 'heading_open' || opening.markup !== '-' ||
          content?.type !== 'inline' || !content.map || closing?.type !== 'heading_close') {
        tokens.push(opening);
        continue;
      }

      const [firstLine, dividerLine] = content.map;
      const dividerMarkup = sourceLines[dividerLine]?.match(/-{3,}[ \t]*$/u)?.[0].trim();
      const previous = tokens.at(-1);
      const hasOpeningDivider = previous?.type === 'hr' && /^-{3,}$/u.test(previous.markup) &&
        previous.level === opening.level && previous.map?.[1] === firstLine;
      if (!dividerMarkup || (dividerLine - firstLine < 2 && !hasOpeningDivider)) {
        tokens.push(opening);
        continue;
      }

      opening.type = 'paragraph_open';
      opening.tag = 'p';
      opening.markup = '';
      opening.map = [firstLine, dividerLine];
      closing.type = 'paragraph_close';
      closing.tag = 'p';
      closing.markup = '';
      const divider = new state.Token('hr', 'hr', 0);
      divider.block = true;
      divider.level = opening.level;
      divider.markup = dividerMarkup;
      divider.map = [dividerLine, dividerLine + 1];
      tokens.push(opening, content, closing, divider);
      index += 2;
    }
    state.tokens = tokens;
  });

  // CommonMark's delimiter rules leave the closing marker literal after a
  // quoted phrase immediately followed by CJK prose.
  let parsingQuotedStrongContent = false;
  md.inline.ruler.before('emphasis', 'quoted_strong', (state, silent) => {
    if (silent || parsingQuotedStrongContent) return false;
    const start = state.pos;
    if (!state.src.startsWith('**', start) || !state.scanDelims(start, false).can_open) return false;
    const closingQuote = strongQuotePairs[state.src[start + 2]];
    if (!closingQuote) return false;
    const quoteEnd = findQuotedStrongClosingMarker(state.src, start + 3, closingQuote);
    if (quoteEnd === -1) return false;
    const end = quoteEnd + closingQuote.length + 2;
    if (state.src[end] === '*' || !cjkScriptStart.test(state.src.slice(end))) return false;

    state.push('strong_open', 'strong', 1).markup = '**';
    const innerTokens: Token[] = [];
    parsingQuotedStrongContent = true;
    try {
      state.md.inline.parse(state.src.slice(start + 2, quoteEnd + 1), state.md, state.env, innerTokens);
    } finally {
      parsingQuotedStrongContent = false;
    }
    const insideLink = 'linkLevel' in state && typeof state.linkLevel === 'number' && state.linkLevel > 0;
    let linkDepth = 0;
    for (const token of innerTokens) {
      // Inline parsing starts at link level zero. Retain the nested label
      // text but let its enclosing link remain the only interactive control.
      if (insideLink && (token.type === 'link_open' || token.type === 'link_close')) {
        linkDepth += token.nesting;
        continue;
      }
      token.level += state.level - linkDepth;
      state.tokens.push(token);
      state.tokens_meta.push(null);
    }
    state.push('strong_close', 'strong', -1).markup = '**';
    state.pos = end;
    return true;
  });

  md.block.ruler.before('paragraph', 'box_drawing_diagram', (state, startLine, endLine, silent) => {
    const first = state.src.slice(state.bMarks[startLine] + state.tShift[startLine], state.eMarks[startLine]);
    if (!boxDrawingStart.test(first)) return false;
    let closingLine = startLine + 1;
    while (closingLine < endLine) {
      const line = state.src.slice(state.bMarks[closingLine] + state.tShift[closingLine], state.eMarks[closingLine]);
      if (boxDrawingEnd.test(line)) break;
      closingLine += 1;
    }
    if (closingLine >= endLine || closingLine <= startLine + 1) return false;
    if (silent) return true;

    const token = state.push('box_drawing_diagram', 'div', 0);
    token.block = true;
    token.map = [startLine, closingLine + 1];
    token.content = state.getLines(startLine, closingLine + 1, state.blkIndent, false).replace(/\n$/u, '');
    state.line = closingLine + 1;
    return true;
  }, { alt: ['paragraph'] });
  md.renderer.rules.box_drawing_diagram = (tokens, index) =>
    '<div class="markdown-box-drawing-diagram">' + md.utils.escapeHtml(tokens[index].content) + '</div>\n';

  // Derive disabled task controls from parsed list items to keep literal
  // checkboxes in prose and code untouched, even when HTML is disabled.
  md.core.ruler.after('inline', 'task_lists', state => {
    const lists: Token[] = [];
    for (const [index, token] of state.tokens.entries()) {
      if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') lists.push(token);
      else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') lists.pop();
      else if (token.type === 'inline') {
        const item = state.tokens[index - 2];
        const text = token.children?.[0];
        const marker = /^\[([ xX])\] /.exec(token.content);
        if (!marker || item?.type !== 'list_item_open' || state.tokens[index - 1].type !== 'paragraph_open' ||
            text?.type !== 'text' || !text.content.startsWith(marker[0])) continue;

        const checkbox = new state.Token('task_list_checkbox', '', 0);
        if (marker[1] !== ' ') checkbox.attrSet('checked', '');
        token.content = token.content.slice(3);
        text.content = text.content.slice(3);
        token.children?.unshift(checkbox);
        item.attrSet('class', 'task-list-item');
        lists.at(-1)?.attrSet('class', 'contains-task-list');
      }
    }
  });
  md.renderer.rules.task_list_checkbox = (tokens, index) =>
    '<input class="task-list-item-checkbox" type="checkbox" disabled' +
    (tokens[index].attrGet('checked') === null ? '' : ' checked') + '>';
}
