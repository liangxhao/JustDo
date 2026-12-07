import { getBrowserLocalFilePath } from '@shared/browser/browserHistory';
import { toMarkdownImageSource } from '@shared/preview/markdownImage';

import { toSanitizedMarkdownDocumentHtml } from '@/libs/openclaw-chat/components/markdown/markdown';

import { isImageFilePath } from './imageFilePreview';

const MARKDOWN_DOCUMENT_PARSE_LIMIT = 140_000;

function resolveDocumentReference(filePath: string, reference: string, kind: 'image' | 'link') {
  const remoteImage = kind === 'image' ? toMarkdownImageSource(reference) : null;
  if (remoteImage) return remoteImage;

  const documentPath = filePath.replace(/\\/gu, '/');
  const windowsDrive = /^[a-z]:\//iu.test(documentPath);
  const unc = documentPath.startsWith('//');
  if (!windowsDrive && !documentPath.startsWith('/')) return null;

  const path = reference.split(/[?#]/u, 1)[0];
  if (!path || path.startsWith('/')) return null;

  try {
    const segments = path.split('/').map(segment => decodeURIComponent(segment));
    if (segments.some(segment => /[\\/:\x00-\x1f\x7f]/u.test(segment))) return null;
    if (
      (windowsDrive || unc) &&
      segments.some(segment => segment !== '.' && segment !== '..' && /[. ]$/u.test(segment))
    )
      return null;

    const encodedPath = documentPath
      .split('/')
      .map((segment, index) =>
        windowsDrive && index === 0 ? segment : encodeURIComponent(segment),
      )
      .join('/');
    const base = new URL(`file:${windowsDrive ? '///' : unc ? '' : '//'}${encodedPath}`);
    const target = new URL(segments.map(segment => encodeURIComponent(segment)).join('/'), base);
    if (unc && target.pathname.split('/')[1] !== base.pathname.split('/')[1]) return null;
    const fragmentStart = reference.indexOf('#');
    if (kind === 'link' && target.pathname === base.pathname && fragmentStart >= 0) {
      return reference.slice(fragmentStart);
    }
    const nativePath = getBrowserLocalFilePath(target.href);
    if (!nativePath) return null;
    if (kind === 'link') return nativePath;

    // Local images must resolve beneath the document directory.
    const directory = new URL('.', base);
    return target.pathname.startsWith(directory.pathname) && isImageFilePath(nativePath)
      ? target.href.replace(/^file:/u, 'localfile:')
      : null;
  } catch {
    return null;
  }
}

export function renderMarkdownFilePreview(content: string, filePath: string): string {
  return toSanitizedMarkdownDocumentHtml(
    content,
    MARKDOWN_DOCUMENT_PARSE_LIMIT,
    (reference, kind) => resolveDocumentReference(filePath, reference, kind),
  );
}
