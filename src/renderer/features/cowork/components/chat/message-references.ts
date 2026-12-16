import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

import { parseReference, type Reference } from '../composer/references';
import { relativeFile } from './file-links';
import { markdownLinkContent } from './markdown-file-links';

type MessageReference = { reference: Reference } | { path: string };

export function messageReferencePath(token: Token): string | undefined {
  return token.type === 'message_reference' ? token.meta.path : undefined;
}

export function installMessageReferences(md: MarkdownIt) {
  md.inline.ruler.before('text', 'message_reference', (state, silent) => {
    if (!state.env.references || state.src[state.pos] !== '@' || markdownLinkContent(state)) return false;
    const source = state.src.slice(state.pos, state.posMax);
    const structured = /^@\[((?:\\.|[^\\\]])+)\]\(dsh-(session|skill|plugin):([^\s)]+)\)/u.exec(source);
    const reference = structured && parseReference(structured[1], structured[2], structured[3]);
    const file = !reference && (state.pos === 0 || /\s/u.test(state.src[state.pos - 1]))
      ? /^@(?:"([^"\r\n]+)"|([^@"\s()[\]]+))/u.exec(source) : null;
    const path = file && relativeFile(state.env.workspace, file[1] ?? file[2], false);
    if (!reference && !path) return false;
    if (!silent) {
      const token = state.push('message_reference', '', 0);
      token.meta = reference ? { reference } : { path };
    }
    state.pos += (reference ? structured![0] : file![0]).length;
    return true;
  });
  md.renderer.rules.message_reference = (tokens, index, _options, env) => {
    const item: MessageReference = tokens[index].meta;
    const escape = md.utils.escapeHtml;
    if ('path' in item) {
      const path = escape(item.path);
      return `<button type="button" class="chat-reference" data-file-path="${path}" title="${path}">@${path}</button>`;
    }
    const { reference } = item;
    const title = escape(reference.id);
    const label = escape(reference.label);
    if (!env.openReferences) return `<span class="chat-reference" title="${title}">@${label}</span>`;
    const slot = env.references.push(reference) - 1;
    return `<button type="button" class="chat-reference" data-chat-reference="${slot}" title="${title}">@${label}</button>`;
  };
}
