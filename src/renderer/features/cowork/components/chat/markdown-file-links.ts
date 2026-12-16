import type MarkdownIt from 'markdown-it';
import backticks from 'markdown-it/lib/rules_inline/backticks.mjs';
import link from 'markdown-it/lib/rules_inline/link.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type Token from 'markdown-it/lib/token.mjs';

import { relativeFile } from './file-links';
import {
  findBareMessageFilePaths, parseMessageFileCode, parseMessageFileDestination, parseMessageFileUrl,
  type MessageFileLinkTarget, type MessageFilePathMatch,
} from './markdown-file-paths';

const fileReference = Symbol('messageFileReference');
const inlineMatches = new WeakMap<StateInline, MessageFilePathMatch[]>();

export function markdownLinkContent(state: StateInline) {
  return 'linkLevel' in state && typeof state.linkLevel === 'number' && state.linkLevel > 0;
}

export function messageFileTarget(token: Token): MessageFileLinkTarget | undefined {
  return token.meta?.[fileReference];
}

function markReference(token: Token, reference: MessageFileLinkTarget) {
  token.meta = { ...token.meta, [fileReference]: reference };
}

function rawLinkDestination(state: StateInline) {
  const labelEnd = state.md.helpers.parseLinkLabel(state, state.pos, true);
  if (labelEnd < 0 || state.src[labelEnd + 1] !== '(') return;
  let position = labelEnd + 2;
  while (position < state.posMax && /\s/u.test(state.src[position])) position += 1;
  const destination = state.md.helpers.parseLinkDestination(state.src, position, state.posMax);
  return destination.ok ? state.src.slice(position, destination.pos) : undefined;
}

export function installMessageFileLinks(md: MarkdownIt) {
  const validate = md.validateLink;
  md.validateLink = url => validate(url) || Boolean(parseMessageFileUrl(url));
  md.inline.ruler.before('text', 'message_file_path', (state, silent) => {
    if (!state.env.workspace || markdownLinkContent(state)) return false;
    let matches = inlineMatches.get(state);
    if (!matches) {
      matches = findBareMessageFilePaths(state.src, { sourceComplete: !state.env.streaming });
      inlineMatches.set(state, matches);
    }
    const match = matches.find(candidate => candidate.start >= state.pos && candidate.end <= state.posMax);
    if (!match) return false;
    const prefix = state.src.slice(state.pos, match.start);
    if (/[\n\\`*_{}[\]<>&!$@]/u.test(prefix)) return false;
    if (!silent) {
      if (prefix) state.push('text', '', 0).content = prefix;
      const opening = state.push('link_open', 'a', 1);
      opening.attrSet('href', '#');
      markReference(opening, match.reference);
      state.push('text', '', 0).content = state.src.slice(match.start, match.end);
      state.push('link_close', 'a', -1);
    }
    state.pos = match.end;
    return true;
  });

  md.inline.ruler.before('backticks', 'message_file_code', (state, silent) => {
    if (!state.env.workspace || state.src[state.pos] !== '`' || markdownLinkContent(state)) return false;
    const start = state.pos;
    const firstToken = state.tokens.length;
    if (!backticks(state, silent)) return false;
    if (!silent) {
      const token = state.tokens.slice(firstToken).find(item => item.type === 'code_inline');
      if (token) {
        const raw = state.src.slice(start + token.markup.length, state.pos - token.markup.length);
        const reference = !/\s/u.test(raw) && parseMessageFileCode(raw);
        if (reference) markReference(token, reference);
      }
    }
    return true;
  });

  md.inline.ruler.before('link', 'message_file_destination', (state, silent) => {
    if (!state.env.workspace || state.src[state.pos] !== '[') return false;
    const raw = rawLinkDestination(state);
    const firstToken = state.tokens.length;
    if (!link(state, silent)) return false;
    if (!silent && raw !== undefined) {
      const opening = state.tokens.slice(firstToken).find(token => token.type === 'link_open');
      const href = opening?.attrGet('href');
      const reference = href && parseMessageFileDestination(href, raw);
      if (opening && reference) markReference(opening, reference);
    }
    return true;
  });
}

// Only submit a relative target to the existing workspace capability. All
// filesystem identity and containment checks still run at the Main boundary.
export function workspaceMarkdownPath(workspace: string | undefined, target: MessageFileLinkTarget) {
  if (!workspace) return;
  try {
    if (target.sourceKind === 'native-path') return relativeFile(workspace, target.target, false);
    if (target.sourceKind === 'markdown-uri') return relativeFile(workspace, decodeURIComponent(target.target), false);
    const pathname = decodeURIComponent(new URL(target.target).pathname);
    const nativePath = /^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname;
    if (nativePath.startsWith('/') &&
        !nativePath.startsWith(workspace.replaceAll('\\', '/').replace(/\/?$/, '/'))) return;
    return relativeFile(workspace, nativePath, false);
  } catch { /* Invalid encoding. */ }
}
