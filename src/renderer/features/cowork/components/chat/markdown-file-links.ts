import type { MessageFileLinkTarget } from '@shared/chat/markdown-file-paths.js';
import { relativeFile } from './file-links';

export { installMessageFileLinks, markdownLinkContent, messageFileTarget } from '@shared/chat/markdown-file-links.js';

// Main performs filesystem identity and containment checks on the relative target.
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
