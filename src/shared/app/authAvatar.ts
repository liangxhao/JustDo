/// <reference lib="es2022.intl" />

const accountNameSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function getAuthAvatarInitial(accountName: string): string {
  if (!accountName) return '';
  return accountNameSegmenter.segment(accountName)[Symbol.iterator]().next().value?.segment ?? '';
}
