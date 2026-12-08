import MarkdownIt from 'markdown-it';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type Token from 'markdown-it/lib/token.mjs';

const MAX_DETAILS_DEPTH = 32;
const DETAILS_STACK = Symbol('markdownDetailsStack');
const SOURCE_OWNERSHIP = Symbol('markdownDetailsSourceOwnership');
const DISCLOSURE_LINE_RE = /^[ \t]*<\/?(?:details|summary)(?=[\s>])/i;
// Consume complete HTML tags, including quoted attribute values, before deciding
// whether a tag belongs to the deliberately small disclosure grammar.
const HTML_TAG_RE = /<(?:[^<>"']|"[^"]*"|'[^']*')*>/g;
const DETAILS_OPEN_RE = /^<details( open)?>$/i;
const DETAILS_CLOSE_RE = /^<\/details>$/i;
const SUMMARY_OPEN_RE = /^<summary>$/i;
const SUMMARY_CLOSE_RE = /^<\/summary>$/i;
const INLINE_RAW_HTML_OPEN_RE =
  /<!--|<\?|<!\[CDATA\[|<(pre|script|style|textarea)(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
const BLOCK_CONTAINER_TYPES = new Set([
  'blockquote_open',
  'bullet_list_open',
  'ordered_list_open',
  'list_item_open',
]);

type DetailsToken = Token;
type DetailsFrame = { hasSummary: boolean; accepted?: boolean; opening?: DetailsToken };
type DetailsBlockState = StateBlock & { [DETAILS_STACK]?: DetailsFrame[] };
type DetailsTokenSink = {
  push(type: string, tag: string, nesting: -1 | 0 | 1): DetailsToken;
};
type DisclosureTag = { start: number; end: number; raw: string };
type SourceOwnership = {
  codeSpans: Array<[number, number]>;
  htmlTags: Array<[number, number]>;
  rawHtmlSpans: Array<[number, number]>;
};

// Disable HTML for this ownership pass so tag-shaped code examples cannot
// interrupt a paragraph before the inline parser sees both backtick delimiters.
const codeOwnershipParser = new MarkdownIt({ html: false });

function findSourceOwnership(source: string): SourceOwnership {
  const lineOffsets = [0];
  for (const match of source.matchAll(/\n/g)) lineOffsets.push(match.index + 1);
  const tokens: DetailsToken[] = [];
  codeOwnershipParser.block.parse(source, codeOwnershipParser, {}, tokens);
  const literalBlocks: Array<[number, number]> = [];
  const paragraphs: Array<[number, number]> = [];
  const containers: Array<[number, number]> = [];
  for (const token of tokens) {
    if (!token.map) continue;
    const start = lineOffsets[token.map[0]] ?? 0;
    const end = lineOffsets[token.map[1]] ?? source.length;
    if (BLOCK_CONTAINER_TYPES.has(token.type)) containers.push([start, end]);
    if (token.type === 'fence' || token.type === 'code_block') {
      literalBlocks.push([start, end]);
    }
    if (token.type === 'inline') paragraphs.push([start, end]);
  }
  const codeSpans: Array<[number, number]> = [];
  const htmlTags: Array<[number, number]> = [];
  const rawHtmlSpans: Array<[number, number]> = [];
  // Fold only ASCII tag letters so offsets in the original Unicode text still match.
  const lowerSource = source.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const rawScanner = new RegExp(INLINE_RAW_HTML_OPEN_RE.source, 'iy');
  const tagScanner = new RegExp(HTML_TAG_RE.source, 'y');
  // Resolve ownership in source order: code suppresses tag-shaped samples,
  // while raw script/pre text suppresses backticks before later prose is read.
  // This avoids pairing a raw-text backtick with a code delimiter in the answer.
  let index = 0;
  while (index < source.length) {
    const literal = literalBlocks.find(
      ([from, to]) =>
        from <= index &&
        index < to &&
        !rawHtmlSpans.some(([rawFrom, rawTo]) => rawFrom <= from && from < rawTo),
    );
    if (literal) {
      codeSpans.push(literal);
      index = literal[1];
      continue;
    }
    if (source[index] === '`' && !isEscaped(source, index)) {
      let runEnd = index + 1;
      while (source[runEnd] === '`') runEnd += 1;
      const paragraph = paragraphs.find(([from, to]) => from <= index && index < to);
      const blank = /\n[ \t]*\n/g;
      blank.lastIndex = index;
      const paragraphEnd = paragraph?.[1] ?? blank.exec(source)?.index ?? source.length;
      const length = runEnd - index;
      const closer = [...source.slice(runEnd, paragraphEnd).matchAll(/`+/g)].find(
        match => match[0].length === length,
      );
      if (closer) {
        const end = runEnd + closer.index + length;
        codeSpans.push([index, end]);
        index = end;
        continue;
      }
      index = runEnd;
      continue;
    }
    if (source[index] !== '<' || isEscaped(source, index)) {
      index += 1;
      continue;
    }
    rawScanner.lastIndex = index;
    const raw = rawScanner.exec(source);
    if (raw?.index === index) {
      const closer = raw[1]
        ? `</${raw[1].toLowerCase()}>`
        : raw[0] === '<!--'
          ? '-->'
          : raw[0] === '<?'
            ? '?>'
            : ']]>';
      const closing = lowerSource.indexOf(closer.toLowerCase(), index + raw[0].length);
      const containerEnd = containers.reduce(
        (end, [from, to]) => (from <= index && index < to ? Math.min(end, to) : end),
        source.length,
      );
      const end = Math.min(closing < 0 ? source.length : closing + closer.length, containerEnd);
      rawHtmlSpans.push([index, end]);
      index = end;
      continue;
    }
    tagScanner.lastIndex = index;
    const tag = tagScanner.exec(source);
    if (tag?.index === index) {
      htmlTags.push([index, index + tag[0].length]);
      index += tag[0].length;
    } else index += 1;
  }
  return { codeSpans, htmlTags, rawHtmlSpans };
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function scanDisclosureLine(
  line: string,
  ownership: SourceOwnership,
  offset: number,
): DisclosureTag[] | null {
  if (!DISCLOSURE_LINE_RE.test(line)) return null;
  const tags: DisclosureTag[] = [];
  for (const match of line.matchAll(HTML_TAG_RE)) {
    const start = match.index;
    const position = offset + start;
    if (
      !/^<\/?(?:details|summary)(?=[\s>])/i.test(match[0]) ||
      isEscaped(line, start) ||
      ownership.codeSpans.some(([from, to]) => from <= position && position < to) ||
      ownership.rawHtmlSpans.some(([from, to]) => from <= position && position < to) ||
      ownership.htmlTags.some(([from, to]) => from < position && position < to)
    )
      continue;
    tags.push({ start, end: start + match[0].length, raw: match[0] });
  }
  return tags.length > 0 ? tags : null;
}

function walkDisclosureTags(
  tags: readonly DisclosureTag[],
  stack: DetailsFrame[],
  callbacks: {
    onOpen: (tag: DisclosureTag, expanded: boolean) => DetailsToken;
    onClose: (tag: DisclosureTag) => void;
    onSummary: (open: DisclosureTag, close: DisclosureTag) => void;
  },
): void {
  const nextSummaryCloses: number[] = [];
  let nearestClose = -1;
  for (let index = tags.length - 1; index >= 0; index -= 1) {
    nextSummaryCloses[index] = nearestClose;
    if (SUMMARY_CLOSE_RE.test(tags[index].raw)) nearestClose = index;
  }
  for (let index = 0; index < tags.length; index += 1) {
    const tag = tags[index];
    const opening = DETAILS_OPEN_RE.exec(tag.raw);
    if (opening) {
      const accepted = stack.length < MAX_DETAILS_DEPTH;
      stack.push({
        accepted,
        hasSummary: false,
        opening: accepted ? callbacks.onOpen(tag, Boolean(opening[1])) : undefined,
      });
    } else if (DETAILS_CLOSE_RE.test(tag.raw) && stack.length > 0) {
      const frame = stack.pop();
      if (frame?.accepted !== false) callbacks.onClose(tag);
    } else if (SUMMARY_OPEN_RE.test(tag.raw)) {
      const frame = stack[stack.length - 1];
      if (!frame || frame.accepted === false || frame.hasSummary) continue;
      const closeIndex = nextSummaryCloses[index];
      if (closeIndex >= 0) {
        callbacks.onSummary(tag, tags[closeIndex]);
        frame.hasSummary = true;
        if (frame.opening) frame.opening.meta = { ...frame.opening.meta, hasSummary: true };
        index = closeIndex;
      }
    }
  }
}

function pushInlineBlock(
  sink: DetailsTokenSink,
  content: string,
  line: number,
  kind: 'paragraph' | 'summary' = 'paragraph',
): void {
  if (kind === 'paragraph' && !content.trim()) return;
  const open = sink.push(`${kind}_open`, kind === 'paragraph' ? 'p' : 'summary', 1);
  open.map = [line, line + 1];
  if (kind === 'summary') open.meta = { emptySummary: !content.trim() };
  const inline = sink.push('inline', '', 0);
  inline.map = [line, line + 1];
  inline.content = content;
  inline.children = [];
  sink.push(`${kind}_close`, kind === 'paragraph' ? 'p' : 'summary', -1);
}

function pushDisclosureLine(
  sink: DetailsTokenSink,
  line: string,
  lineNumber: number,
  stack: DetailsFrame[],
  tags: readonly DisclosureTag[],
): void {
  let cursor = 0;
  const flushText = (tag: DisclosureTag, end = tag.end) => {
    pushInlineBlock(sink, line.slice(cursor, tag.start), lineNumber);
    cursor = end;
  };
  walkDisclosureTags(tags, stack, {
    onOpen(tag, expanded) {
      flushText(tag);
      const token = sink.push('details_open', 'details', 1);
      token.map = [lineNumber, lineNumber + 1];
      token.meta = { hasSummary: false };
      if (expanded) token.attrSet('open', '');
      return token;
    },
    onClose(tag) {
      flushText(tag);
      sink.push('details_close', 'details', -1).map = [lineNumber, lineNumber + 1];
    },
    onSummary(open, close) {
      flushText(open, close.end);
      pushInlineBlock(sink, line.slice(open.end, close.start), lineNumber, 'summary');
    },
  });
  pushInlineBlock(sink, line.slice(cursor), lineNumber);
}

function detailsBlockRule(
  state: DetailsBlockState,
  startLine: number,
  _endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) {
    return false;
  }
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const line = state.src.slice(start, state.eMarks[startLine]);
  const tags = scanDisclosureLine(line, state.env[SOURCE_OWNERSHIP], start);
  if (!tags) return false;
  if (silent) return true;
  pushDisclosureLine(state, line, startLine, (state[DETAILS_STACK] ??= []), tags);
  state.line = startLine + 1;
  return true;
}

export function installMarkdownDetails<Environment>(
  parser: MarkdownIt,
  options: { fallbackLabel: (env: Environment) => string },
): void {
  parser.core.ruler.before('block', 'details_source_ownership', state => {
    state.env[SOURCE_OWNERSHIP] = findSourceOwnership(state.src);
  });
  parser.block.ruler.before('html_block', 'details_block', detailsBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote'],
  });
  parser.core.ruler.after('block', 'details_balance', state => {
    let unclosed = 0;
    for (const token of state.tokens) {
      if (token.type === 'details_open') unclosed += 1;
      else if (token.type === 'details_close') unclosed -= 1;
    }
    while (unclosed > 0) {
      unclosed -= 1;
      const token = new state.Token('details_close', 'details', -1);
      token.block = true;
      token.level = unclosed;
      state.tokens.push(token);
    }
  });
  parser.renderer.rules.details_open = (tokens, index, _renderOptions, env) => {
    const token = tokens[index];
    const opening = `<details class="markdown-disclosure"${token.attrGet('open') === null ? '' : ' open'}>`;
    return token.meta?.hasSummary
      ? opening
      : `${opening}<summary>${parser.utils.escapeHtml(options.fallbackLabel(env))}</summary>`;
  };
  parser.renderer.rules.details_close = () => '</details>\n';
  parser.renderer.rules.summary_open = (tokens, index, _renderOptions, env) =>
    tokens[index].meta?.emptySummary
      ? `<summary>${parser.utils.escapeHtml(options.fallbackLabel(env))}`
      : '<summary>';
  parser.renderer.rules.summary_close = () => '</summary>';
}
