import type { CoworkAttachmentPayload } from '@shared/cowork/attachments';

import type { NativeMessageQuote } from '@/libs/openclaw-chat/message-actions';
import { chatTranslations } from '@/services/i18n/chatTranslations';

import type { MessageQuote } from '../../../../../../../plugins/sdk/app-plugin-sdk/metadata';

export type { MessageQuote } from '../../../../../../../plugins/sdk/app-plugin-sdk/metadata';
export type { MessageQuoteHandler, NativeMessageQuote } from '@/libs/openclaw-chat/message-actions';

export const MESSAGE_QUOTE_KIND = {
  MESSAGE: 'message',
  EXTENSION: 'extension',
} as const;

export const EMPTY_MESSAGE_QUOTES: readonly MessageQuote[] = [];
function quoteText(quote: MessageQuote): string {
  return quote.kind === MESSAGE_QUOTE_KIND.EXTENSION ? quote.context : quote.text;
}

export function messageQuoteAttachments(
  quotes: readonly MessageQuote[],
): CoworkAttachmentPayload[] {
  return quotes
    .filter(
      (quote): quote is NativeMessageQuote =>
        !quote.kind || quote.kind === MESSAGE_QUOTE_KIND.MESSAGE,
    )
    .map(messageQuoteAttachment);
}

/** Keep the visible quote in native history as well as the source attachment. */
export function quotedGatewayPrompt(
  prompt: string,
  gatewayPrompt: string | undefined,
  quotes: readonly MessageQuote[],
  sideChat: boolean,
): string | undefined {
  if (!quotes.length) return gatewayPrompt;
  if (sideChat && gatewayPrompt === undefined) return undefined;
  return appendMessageQuotes(gatewayPrompt ?? prompt, quotes, '', sideChat);
}

export function appendMessageQuotes(
  prompt: string,
  quotes: readonly MessageQuote[],
  _label: string,
  singleLine = false,
): string {
  if (!quotes.length) return prompt;
  if (singleLine) {
    // OpenClaw Control UI companion prefill: compact selection, capped at 300 chars.
    return (
      quotes
        .map(quote => {
          if (quote.kind === MESSAGE_QUOTE_KIND.EXTENSION)
            return `Regarding ${quoteText(quote)}: `;
          const compact = quote.text.replace(/\s+/g, ' ').trim();
          const text = compact.slice(0, 300).replace(/[\uD800-\uDBFF]$/, '');
          return `Regarding "${text}": `;
        })
        .join('') + prompt
    );
  }
  return [
    prompt,
    ...quotes.map(quote =>
      quoteText(quote)
        .split('\n')
        .map(line => '> ' + line)
        .join('\n'),
    ),
  ].join('\n\n');
}

/** Raw slash commands keep their arguments exact and leave quote drafts untouched. */
export function submittedMessageQuotes(
  quotes: readonly MessageQuote[],
  slashCommand: boolean,
): readonly MessageQuote[] {
  return slashCommand ? EMPTY_MESSAGE_QUOTES : quotes;
}

/** Clear only the snapshot accepted by the transport; later draft additions survive. */
export async function submitMessageQuoteDrafts(
  quotes: readonly MessageQuote[],
  submit: () => boolean | void | Promise<boolean | void>,
  clearAccepted: (ids: string[]) => void,
): Promise<boolean | void> {
  const ids = quotes.map(quote => quote.id);
  const result = await submit();
  if (result !== false && ids.length) clearAccepted(ids);
  return result;
}

/** Display-only projection of our quote transport; never changes native history or send text. */
export function renderMessageQuoteText(source: string, _label: string): string {
  let display = source;
  for (const context of [
    chatTranslations.zh.messageQuoteContext,
    chatTranslations.en.messageQuoteContext,
  ]) {
    const escaped = context.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(
      escaped + String.raw`\s+(\()?({(?:[^{}"]|"(?:\\.|[^"\\])*")*})(\))?`,
      'g',
    );
    display = display.replace(pattern, (original, open, json, close) => {
      try {
        const quote = JSON.parse(json) as Record<string, unknown>;
        if (typeof quote.sessionKey !== 'string' || typeof quote.entryId !== 'string')
          return original;
        if (open && close && Object.keys(quote).length === 2) return `\n\n`;
        if (!open && !close && typeof quote.text === 'string' && Object.keys(quote).length === 3)
          return `\n\n${quote.text
            .split('\n')
            .map(line => '> ' + line)
            .join('\n')}\n\n`;
      } catch {
        /* Ordinary user text stays unchanged. */
      }
      return original;
    });
  }
  return display;
}

function formatMessageQuote(quote: NativeMessageQuote): string {
  const source = [
    `Source session: ${quote.sessionKey}`,
    ...(quote.entryId ? [`Source entry: ${quote.entryId}`] : []),
    `Selected text UTF-16 length: ${quote.text.length}`,
    ...(quote.start !== undefined && quote.end !== undefined
      ? [`DOM text UTF-16 range: [${quote.start}, ${quote.end})`]
      : []),
  ].join('\n');
  return `Selected text:\n${quote.text}\n\n${source}`;
}

export function companionSelectionContext(quotes: readonly MessageQuote[]): string | undefined {
  return quotes.map(quote =>
    quote.kind === MESSAGE_QUOTE_KIND.EXTENSION ? quote.context : formatMessageQuote(quote),
  ).join('\n\n') || undefined;
}

/** Native Control UI selection-comment.txt payload, delivered through the attachment bridge. */
export function messageQuoteAttachment(quote: NativeMessageQuote): CoworkAttachmentPayload {
  const bytes = new TextEncoder().encode(formatMessageQuote(quote));
  return {
    name: 'selection-comment.txt',
    mimeType: 'text/plain',
    base64Data: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')),
  };
}
