import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { localHtmlAddress, nativeHtmlInput } from '../../../shared/browser/local-html.js';

/** Call from an explicit address-bar action or a verified workspace file action. */
export function resolveLocalHtml(value: unknown) {
  if (typeof value !== 'string') return;
  const input = value.trim();
  const address = localHtmlAddress(input);
  if (!address && !nativeHtmlInput(input)) return;
  try {
    const source = address ? new URL(address) : undefined;
    const file = source ? fileURLToPath(source) : input;
    if (!isAbsolute(file) || !statSync(file).isFile()) return;
    const url = pathToFileURL(realpathSync.native(file));
    if (source) {
      url.search = source.search;
      url.hash = source.hash;
    }
    return localHtmlAddress(url.href);
  } catch {
    // The user may have pasted a path to a removed file.
  }
}
