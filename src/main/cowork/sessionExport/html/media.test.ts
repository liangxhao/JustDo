import { expect, test } from 'vitest';

import { readSessionExportHtmlMedia, readSessionExportInlineImage } from './media';

const PNG_DATA = 'iVBORw0KGgo=';
const PNG_URL = `data:image/png;base64,${PNG_DATA}`;

test('keeps supported inline media from native history and attachment blocks', () => {
  expect(readSessionExportHtmlMedia({
    type: 'image', source: { type: 'base64', media_type: 'IMAGE/PNG', data: PNG_DATA }, alt: '桌面截图',
  })).toEqual({ kind: 'image', label: '桌面截图', dataUrl: PNG_URL });
  expect(readSessionExportHtmlMedia({ type: 'input_image', image_url: { url: PNG_URL } }))
    .toEqual({ kind: 'image', dataUrl: PNG_URL });
  expect(readSessionExportHtmlMedia({
    type: 'input_audio', input_audio: { format: 'wav', data: 'UklGRg==' },
  })).toEqual({ kind: 'audio', dataUrl: 'data:audio/wav;base64,UklGRg==' });
  expect(readSessionExportHtmlMedia({
    type: 'attachment', attachment: { label: 'Preview', url: 'data:video/mp4;base64,AAAAHGZ0eXBpc29t' },
  })).toEqual({ kind: 'video', label: 'Preview', dataUrl: 'data:video/mp4;base64,AAAAHGZ0eXBpc29t' });
});

test('projects unavailable media as labels without exposing reference URLs or paths', () => {
  expect(readSessionExportHtmlMedia({ type: 'image_url', image_url: 'https://media.invalid/secret/report%20cover.png?token=fixture' }))
    .toEqual({ kind: 'image', label: 'report cover.png' });
  expect(readSessionExportHtmlMedia({ type: 'file', path: 'C:\\work\\private\\report.pdf' }))
    .toEqual({ kind: 'file', label: 'report.pdf' });
  expect(readSessionExportHtmlMedia({ type: 'file', path: 'reports/100% #1.pdf' }))
    .toEqual({ kind: 'file', label: '100% #1.pdf' });
  expect(readSessionExportHtmlMedia({ type: 'attachment_error', attachment: { kind: 'image', label: 'Cover', url: PNG_URL } }))
    .toEqual({ kind: 'image', label: 'Cover' });
});

test('rejects active, malformed, oversized or incorrectly classified inline data', () => {
  const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
  expect(readSessionExportHtmlMedia({ type: 'image_url', image_url: svg })).toEqual({ kind: 'image' });
  expect(readSessionExportHtmlMedia({ type: 'image', url: 'data:text/html;base64,PHNjcmlwdD4=' }))
    .toEqual({ kind: 'image' });
  expect(readSessionExportHtmlMedia({ type: 'image', url: 'data:audio/wav;base64,UklGRg==' }))
    .toEqual({ kind: 'image' });
  expect(readSessionExportInlineImage('data:image/png;base64,KAAA')).toBeUndefined();
  expect(readSessionExportInlineImage('data:image/png;base64,' + 'AAAA'.repeat(1_398_102))).toBeUndefined();
  expect(readSessionExportInlineImage(svg)).toBeUndefined();
  expect(readSessionExportInlineImage(PNG_URL)).toBe(PNG_URL);
});
