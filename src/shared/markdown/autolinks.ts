import type MarkdownIt from 'markdown-it';

type Linkifier = MarkdownIt['linkify'];
type Match = NonNullable<ReturnType<Linkifier['matchAtStart']>>;

const prosePunctuation = /[，。；：！？、（）“”‘’「」『』《》【】]/u;
const inlineBoundary = new RegExp(/[\s\p{Cc}<>]/u.source + '|' + prosePunctuation.source, 'u');

function extendNestedParentheses(match: Match, source: string, matchAtStart: Linkifier['matchAtStart']) {
  if ((match.schema !== 'http:' && match.schema !== 'https:') ||
      source[match.lastIndex] !== ')' || !match.raw.includes('(')) return match;

  // Linkify-it stops at the first closing parenthesis in a nested group.
  // Mask inner pairs without moving any offsets, then recover the original URL.
  const candidate = source.slice(match.index);
  let depth = 0;
  const flattened = candidate.replace(/[()]/g, char => {
    if (char === '(') return ++depth > 1 ? '_' : char;
    const inner = depth > 1;
    depth = Math.max(0, depth - 1);
    return inner ? '_' : char;
  });
  if (flattened === candidate) return match;
  const extended = matchAtStart(flattened);
  if (!extended || extended.lastIndex <= match.raw.length) return match;
  const raw = candidate.slice(0, extended.lastIndex);
  return { ...match, lastIndex: match.index + raw.length, raw, text: raw, url: raw };
}

export function installMarkdownAutolinks(linkify: Linkifier) {
  linkify.set({ fuzzyLink: false });
  const matchAtStart = linkify.matchAtStart.bind(linkify);
  const matchAll = linkify.match.bind(linkify);
  linkify.matchAtStart = source => {
    // MarkdownIt passes the entire remaining inline text. Bound it before
    // linkifying so adjacent URLs don't scan the same long suffix repeatedly.
    const boundary = source.search(inlineBoundary);
    const candidate = boundary < 0 ? source : source.slice(0, boundary);
    const match = matchAtStart(candidate);
    return match && extendNestedParentheses(match, candidate, matchAtStart);
  };
  linkify.match = source => {
    if (!prosePunctuation.test(source)) return matchAll(source);
    // Split before matching so adjoining links remain independent.
    const matches: Match[] = [];
    let offset = 0;
    for (const segment of source.split(prosePunctuation)) {
      for (const match of matchAll(segment) ?? []) {
        matches.push({ ...match, index: offset + match.index, lastIndex: offset + match.lastIndex });
      }
      offset += segment.length + 1;
    }
    // MarkdownIt already detected a potential link and expects an array here.
    return matches;
  };
}
