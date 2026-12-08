import type MarkdownIt from 'markdown-it';

type Linkifier = MarkdownIt['linkify'];
type MatchAtStart = Linkifier['matchAtStart'];
type AutolinkMatch = NonNullable<ReturnType<MatchAtStart>>;

const CJK_URL_TRAILING_PUNCTUATION_RE = /[，。；！？、（）]/u;

function extendNestedHttpAutolink(match: AutolinkMatch, source: string, matchAtStart: MatchAtStart): void {
  if (
    (match.schema !== 'http:' && match.schema !== 'https:') ||
    source[match.lastIndex] !== ')' ||
    !match.raw.includes('(')
  ) {
    return;
  }

  // Linkify-it accepts a parenthesized group only through its first closing
  // parenthesis. Mask inner pairs at the same offsets and let it find the end.
  const [candidate] = source.slice(match.index).split(/[\s\p{Cc}<>｜]/u, 1);
  let depth = 0;
  const flattened = candidate.replace(/[()]/gu, parenthesis => {
    if (parenthesis === '(') {
      depth += 1;
      return depth > 1 ? '_' : parenthesis;
    }
    const nested = depth > 1;
    depth = Math.max(0, depth - 1);
    return nested ? '_' : parenthesis;
  });
  if (flattened === candidate) return;

  const extended = matchAtStart(flattened);
  if (!extended || extended.lastIndex <= match.raw.length) return;
  const raw = candidate.slice(0, extended.lastIndex);
  match.lastIndex = match.index + raw.length;
  match.raw = raw;
  match.text = raw;
  match.url = raw;
}

function trimCjkUrlTrailingText(match: AutolinkMatch): void {
  const punctuationIndex = match.raw.search(CJK_URL_TRAILING_PUNCTUATION_RE);
  if (punctuationIndex === -1) return;

  match.lastIndex = match.index + punctuationIndex;
  match.raw = match.raw.slice(0, punctuationIndex);
  match.text = match.text.slice(0, punctuationIndex);
  match.url = match.url.slice(0, punctuationIndex);
}

/** Use the same Markdown autolink boundaries in chat and exported pages. */
export function installChatAutolinks(linkify: Linkifier): void {
  linkify.set({ fuzzyLink: false });
  const matchAtStart: MatchAtStart = linkify.matchAtStart.bind(linkify);
  const matchAll: Linkifier['match'] = linkify.match.bind(linkify);
  const normalize = (match: AutolinkMatch, text: string) => {
    extendNestedHttpAutolink(match, text, matchAtStart);
    trimCjkUrlTrailingText(match);
  };
  linkify.match = text => {
    const matches = matchAll(text);
    if (!matches) return null;

    let previousEnd = 0;
    return matches.filter(match => {
      if (match.index < previousEnd) return false;
      normalize(match, text);
      previousEnd = match.lastIndex;
      return true;
    });
  };
  linkify.matchAtStart = text => {
    const match = matchAtStart(text);
    if (match) normalize(match, text);
    return match;
  };
}
