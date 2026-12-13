const sourceExtensions = new Set(
  ('json jsonc jsonl ndjson csv tsv yaml yml toml ini xml conf properties cfg config cnf lock service desktop ' +
    'srt vtt ass lrc diff patch js cjs mjs jsx ts cts mts tsx css scss less py sh bash ps1 bat java go rs c h cpp cs sql ' +
    'vue svelte astro rb php lua r kt kts swift scala hpp cc cxx sass styl graphql gql proto http rest mk ' +
    'txt log rst adoc tex bib ipynb').split(' '),
);

const sourceNames = new Set(
  ('.editorconfig .eslintrc .gitattributes .git-blame-ignore-revs .gitignore .gitmodules .npmignore .npmrc .nvmrc ' +
    '.prettierignore .prettierrc .stylelintrc .dockerignore authors changelog dockerfile license makefile notice procfile').split(' '),
);

export function isPreviewableDotfile(name: string) {
  const filename = name.toLowerCase();
  return filename.startsWith('.') &&
    (sourceNames.has(filename) || filename === '.env' || filename.startsWith('.env.'));
}

const mimeGroups = {
  'image/png': 'png apng',
  'image/jpeg': 'jpg jpeg jpe jfif pjpeg pjp',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/avif': 'avif',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav wave',
  'audio/ogg': 'ogg oga opus',
  'audio/flac': 'flac',
  'audio/mp4': 'm4a m4b',
  'audio/aac': 'aac',
  'audio/webm': 'weba',
  'video/mp4': 'mp4 m4v',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'application/pdf': 'pdf',
  'text/html': 'html htm',
  'application/xhtml+xml': 'xhtml',
  'text/css': 'css',
  'font/woff': 'woff',
  'font/woff2': 'woff2',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
} as const;

export type PreviewAssetMime = keyof typeof mimeGroups;
const extensions = new Map(Object.entries(mimeGroups).flatMap(([mime, names]) =>
  names.split(' ').map(name => [name, mime as PreviewAssetMime] as const)));

export function previewAssetMime(name: string) {
  return extensions.get(fileExtension(name));
}

function fileExtension(name: string) {
  return /\.([^./]+)$/.exec(name.toLowerCase())?.[1] ?? '';
}

export function filePreviewKind(path: string): 'text' | 'markdown' | 'html' | 'drawio' | 'pdf' | 'audio' | 'video' | 'image' | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const ext = fileExtension(name);
  const mime = extensions.get(ext);
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';
  if (mime?.startsWith('image/')) return 'image';
  if (mime?.startsWith('audio/')) return 'audio';
  if (mime?.startsWith('video/')) return 'video';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'drawio') return 'drawio';
  if (sourceExtensions.has(ext) || sourceNames.has(name) || isPreviewableDotfile(name)) return 'text';
}
