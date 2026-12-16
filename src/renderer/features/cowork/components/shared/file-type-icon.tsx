import {
  ArchiveBoxArrowDownIcon, CodeBracketIcon, DocumentIcon, DocumentTextIcon, FilmIcon, MusicalNoteIcon,
  PhotoIcon, ShareIcon,
} from '@heroicons/react/24/outline';
import { createContext, useContext } from 'react';

import { previewAssetMime } from '@shared/preview/file-preview.js';
import { matchingFileApps } from '@shared/preview/file-apps.js';
import type { PanelApp } from '@shared/protocol.js';
import { AppIcon } from '@/shared/components/app-icon';
import { DrawioIcon } from '../../../../../../plugins/extensions/drawio/icon';

export const WorkspaceFileApps = createContext<readonly PanelApp[] | undefined>(undefined);

type Appearance = { color: string; kind: string } & (
  { glyph: string } | { icon: typeof DocumentIcon } | { mark: string }
);

const git: Appearance = { color: '#f05032', glyph: '◆', kind: 'git' };
const prettier: Appearance = { color: '#22b8cf', icon: DocumentTextIcon, kind: 'prettier' };
const markdown: Appearance = { color: '#4ade80', glyph: 'M↓', kind: 'markdown' };
const javascript: Appearance = { color: '#d4b830', glyph: 'JS', kind: 'javascript' };
const html: Appearance = { color: '#e87924', glyph: '#', kind: 'html' };
const json: Appearance = { color: '#e87924', glyph: '{}', kind: 'json' };
const yaml: Appearance = { color: '#e11d48', icon: CodeBracketIcon, kind: 'yaml' };
const text: Appearance = { color: '#6b7280', icon: DocumentTextIcon, kind: 'text' };
const code: Appearance = { color: '#8b5cf6', icon: CodeBracketIcon, kind: 'code' };
const unknown: Appearance = { color: '#9ca3af', icon: DocumentTextIcon, kind: 'file' };
const drawio: Appearance = { color: '#f08705', icon: DrawioIcon, kind: 'diagram' };

const names = new Map<string, Appearance>([
  ['.gitattributes', git], ['.gitignore', git], ['.gitmodules', git],
  ['.prettierignore', prettier], ['.prettierrc', prettier], ['agents.md', markdown],
  ['claude.md', { color: '#f59e0b', glyph: '✳', kind: 'claude' }], ['license', { ...unknown, kind: 'text' }],
]);

const types: Array<[string, Appearance]> = [
  ['cjs mjs js', javascript],
  ['jsx', { color: '#61dafb', glyph: 'JS', kind: 'javascript-react' }],
  ['ts', { color: '#3178c6', glyph: 'TS', kind: 'typescript' }],
  ['tsx', { color: '#61dafb', glyph: 'TS', kind: 'typescript-react' }],
  ['css', { color: '#3b82f6', glyph: '#', kind: 'css' }],
  ['scss', { color: '#ec4899', glyph: '#', kind: 'stylesheet' }],
  ['htm html xhtml', html],
  ['json jsonc jsonl', json],
  ['md markdown', markdown],
  ['yaml yml', yaml],
  ['doc docx odt', { color: '#2b579a', mark: 'W', kind: 'word' }],
  ['csv tsv xls xlsx ods', { color: '#217346', mark: 'X', kind: 'excel' }],
  ['ppt pptx odp', { color: '#d24726', mark: 'P', kind: 'ppt' }],
  ['pdf', { color: '#ff0000', mark: 'PDF', kind: 'pdf' }],
  ['zip rar 7z tar tgz gz bz2', { color: '#f59e0b', icon: ArchiveBoxArrowDownIcon, kind: 'archive' }],
  ['vsdx', { color: '#e87924', icon: ShareIcon, kind: 'diagram' }],
  ['txt log rst toml ini cfg env', text],
  ['py java go rs c cpp h xml sh bat rb php swift kt less ps1 cs sql vue svelte', code],
];

const extensions = new Map(types.flatMap(([group, appearance]) =>
  group.split(' ').map(extension => [extension, appearance] as const)));

function getAppearance(name: string): Appearance {
  const filename = name.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (filename.endsWith('.drawio')) return drawio;
  const known = names.get(filename);
  if (known) return known;
  if (filename.includes('eslint')) return { ...code, kind: 'eslint' };
  if (filename.includes('prettier')) return prettier;
  const extension = filename.match(/\.([^.]+)$/)?.[1] ?? '';
  const type = extensions.get(extension);
  if (type) return type;
  const mime = previewAssetMime(filename);
  if (mime?.startsWith('image/') || /^(tiff?|heic|psd|ai)$/.test(extension)) {
    return { color: '#3b82f6', icon: PhotoIcon, kind: 'image' };
  }
  if (mime?.startsWith('audio/') || /^(wma|ape)$/.test(extension)) {
    return { color: '#ec4899', icon: MusicalNoteIcon, kind: 'audio' };
  }
  if (mime?.startsWith('video/') || /^(avi|wmv|flv|ogv)$/.test(extension)) {
    return { color: '#6366f1', icon: FilmIcon, kind: 'video' };
  }
  return unknown;
}

export function WorkspaceFileIcon({ name, appId, tool }: { name: string; appId?: string | null; tool?: string }) {
  const catalog = useContext(WorkspaceFileApps);
  const appearance = getAppearance(name);
  const candidates = appId === undefined ? matchingFileApps(catalog, name) : undefined;
  const handler = candidates?.length === 1 ? candidates[0] : undefined;
  const owner = appId ?? handler?.appId;
  const app = owner ? catalog?.find(item => item.id === owner) : undefined;
  const icons = app?.fileTools?.find(item => item.name === (tool ?? handler?.tool))?.icons ?? app?.icons;
  let fallback;
  if ('glyph' in appearance) {
    fallback = <span className="workspace-file-glyph">{appearance.glyph}</span>;
  } else if ('mark' in appearance) {
    fallback = <svg viewBox="0 0 24 24" fill="none">
      <path stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
        d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
      <text x="12" y="17.5" textAnchor="middle" fill="currentColor"
        fontSize={appearance.mark.length > 1 ? 5.5 : 7} fontWeight="bold" fontFamily="Arial, sans-serif">
        {appearance.mark}
      </text>
    </svg>;
  } else {
    fallback = <appearance.icon />;
  }
  return <span className="workspace-file-icon" aria-hidden="true"
    data-file-icon-kind={appearance.kind} style={{ color: appearance.color }}>
    {app && icons?.length ? <AppIcon app={{ ...app, icons }} fallback={fallback} /> : fallback}
  </span>;
}
