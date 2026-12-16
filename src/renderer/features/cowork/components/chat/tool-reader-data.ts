import { parsePatch } from '@deepseek-ai/dsh-fs-patch';
import type { StructuredPatchHunk } from 'diff';

import type { ToolPreview } from '@shared/protocol.js';

const maxDiffLines = 600;
const maxDiffHunks = 40;
export const outputPageChars = 16_000;

type ToolArguments = Record<string, unknown>;

const languageAliases: Record<string, string> = {
  bat: 'dos', cjs: 'javascript', cs: 'csharp', html: 'xml', js: 'javascript', jsx: 'javascript',
  md: 'markdown', mjs: 'javascript', ps1: 'powershell', py: 'python', rs: 'rust', sh: 'bash',
  svg: 'xml', ts: 'typescript', tsx: 'typescript', yml: 'yaml',
};

export function toolFileLanguage(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (name === 'dockerfile' || name === 'makefile') return name;
  const extension = /\.([a-z\d]+)$/.exec(name)?.[1] ?? '';
  return Object.hasOwn(languageAliases, extension) ? languageAliases[extension] : extension;
}

const writeCodeExtensions = new Set((
  'astro bash bat c cc cfg cjs cmd cnf conf config cpp cs css cts cxx desktop dockerfile go gql graphql h hh hpp htm html hxx ini ' +
  'java js json jsonc jsonl jsx kt kts less lua mjs mk mts ndjson php properties ps1 psm1 proto py r rb rs sass scala scss ' +
  'service sh sql styl svelte swift toml ts tsx vue xhtml xml yaml yml zsh'
).split(' '));
const writeCodeAliases: Record<string, string> = {
  astro: 'xml', cc: 'cpp', conf: 'plaintext', config: 'xml', cts: 'typescript', h: 'cpp', hh: 'cpp', hpp: 'cpp', htm: 'xml', hxx: 'cpp',
  jsonc: 'json', jsonl: 'json', mts: 'typescript', ndjson: 'json', psm1: 'powershell', svelte: 'xml',
  vue: 'xml', xhtml: 'xml', zsh: 'bash',
};
const writeCodeNames: Record<string, string> = {
  '.bashrc': 'bash', '.env': 'plaintext', '.env.example': 'plaintext', '.env.local': 'plaintext',
  '.gitconfig': 'plaintext', '.zshrc': 'bash', 'cmakelists.txt': 'plaintext', containerfile: 'dockerfile',
  dockerfile: 'dockerfile', gnumakefile: 'plaintext', makefile: 'plaintext',
};

export function writePreviewLanguage(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (Object.hasOwn(writeCodeNames, name)) return writeCodeNames[name];
  const extension = name.slice(name.lastIndexOf('.') + 1);
  if (name.includes('.') && writeCodeExtensions.has(extension)) {
    return Object.hasOwn(writeCodeAliases, extension) ? writeCodeAliases[extension] : toolFileLanguage(path);
  }
}

export function toolArguments(raw: string | undefined): ToolArguments | undefined {
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as ToolArguments;
  } catch { /* Keep malformed input in the disclosure. */ }
}

export function readableToolArguments(raw: string | undefined, fields: ToolArguments | undefined, preview?: ToolPreview) {
  if ((!raw && !preview) || (raw && !fields)) return raw;
  const input = { ...fields };
  if (preview?.kind === 'write') input.content = preview.content;
  if (preview?.kind === 'edit') Object.assign(input, { old_string: preview.before, new_string: preview.after });
  if (preview?.kind === 'command') input.command = preview.command;
  if (preview?.kind === 'patch') input.input = preview.content;
  return JSON.stringify(input, null, 2);
}

const plainTools = new Set(['skill', 'read_skill_file', 'load_skill']);

export function readableToolResult(text: string, name: string | undefined, fields: ToolArguments | undefined,
  completed: boolean): { text: string; language?: string; terminal?: boolean } {
  if (name === 'read') {
    const path = fields?.file_path ?? fields?.path;
    return { text, language: completed && typeof path === 'string' ? toolFileLanguage(path) : undefined };
  }
  if (name === 'pwsh' || name === 'bash') return { text, terminal: true };
  if ((name && plainTools.has(name)) || !/^\s*(?:\{|\[)/.test(text)) return { text };
  try { return { text: JSON.stringify(JSON.parse(text), null, 2), language: 'json' }; }
  catch { return { text }; }
}

/** Bound rendered pages while retaining entire lines where possible. */
export function outputPageRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + outputPageChars, text.length);
    if (end < text.length) {
      const midpoint = start + outputPageChars / 2;
      const newline = text.slice(midpoint, end).lastIndexOf('\n');
      if (newline >= 0) end = midpoint + newline + 1;
      else if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end -= 1;
      if (text[end - 1] === '\r' && text[end] === '\n') end -= 1;
    }
    ranges.push([start, end]);
    start = end;
  }
  return ranges.length ? ranges : [[0, 0]];
}

type ToolDiffHunk = StructuredPatchHunk & { omittedAt?: number };
type ToolDiffSource = { hunks: StructuredPatchHunk[]; anchors?: (string | undefined)[] };

export type ToolDiffView = {
  hunks: ToolDiffHunk[];
  anchors: (string | undefined)[];
  omittedHunks: number;
  added: number;
  removed: number;
};

/** Use one rendering budget for every file in the tool's patch. */
export function boundToolDiffs<T extends ToolDiffSource>(files: readonly T[]): (T & ToolDiffView)[] {
  const totalHunks = files.reduce((total, file) => total + file.hunks.length, 0);
  const visibleHunks = Math.min(totalHunks, maxDiffHunks);
  const headHunks = totalHunks <= maxDiffHunks ? totalHunks : Math.ceil(maxDiffHunks * .75);
  const tailStart = totalHunks - (visibleHunks - headHunks);
  const perHunk = Math.floor(maxDiffLines / Math.max(visibleHunks, 1));
  let hunkIndex = 0;
  return files.map(file => {
    const hunks: ToolDiffHunk[] = [];
    const anchors: (string | undefined)[] = [];
    let added = 0;
    let removed = 0;
    for (const [index, hunk] of file.hunks.entries()) {
      const visible = hunkIndex < headHunks || hunkIndex >= tailStart;
      hunkIndex++;
      for (const line of hunk.lines) {
        if (line[0] === '+') added++;
        else if (line[0] === '-') removed++;
      }
      if (!visible) continue;
      anchors.push(file.anchors?.[index]);
      if (hunk.lines.length <= perHunk) {
        hunks.push(hunk);
      } else {
        const head = Math.ceil((perHunk - 1) / 2);
        const tail = perHunk - 1 - head;
        hunks.push({ ...hunk, omittedAt: head,
          lines: [...hunk.lines.slice(0, head), ...hunk.lines.slice(hunk.lines.length - tail)] });
      }
    }
    return { ...file, hunks, anchors, omittedHunks: file.hunks.length - hunks.length, added, removed };
  });
}

type PatchFileSource = {
  path: string;
  kind: 'add' | 'update' | 'delete';
  moveTo?: string;
  hunks: StructuredPatchHunk[];
  anchors: Array<string | undefined>;
};
type PatchView = { files: (PatchFileSource & ToolDiffView)[] } | { limited: true };

/** Use the runtime grammar and show the submitted lines, never guessed file contents. */
export function patchToolView(input: string): PatchView | undefined {
  if (input.length > 120_000) return { limited: true };
  let operations: ReturnType<typeof parsePatch>;
  try { operations = parsePatch(input); } catch { return; }
  if (!operations.length) return;
  if (operations.length > 100) return { limited: true };
  const source = input.split(/\r?\n/u);
  const files: PatchFileSource[] = [];
  for (const operation of operations) {
    const { path, kind } = operation;
    const file: PatchFileSource = { path, kind, hunks: [], anchors: [] };
    files.push(file);
    if (operation.kind === 'delete') continue;

    if (operation.kind === 'add') {
      if (!operation.content) continue;
      const lines = operation.content.slice(0, -1).split('\n').map(line => '+' + line);
      file.hunks.push({ oldStart: 1, oldLines: 0, newStart: 1, newLines: lines.length, lines });
      continue;
    }

    file.moveTo = operation.moveTo;
    for (const hunk of operation.hunks) {
      let offset = hunk.lineNumber - 1;
      if (/^@@(?: |$)/u.test(source[offset]?.trimEnd() ?? '')) offset += 1;
      let oldLines = hunk.oldLines.length;
      let newLines = hunk.newLines.length;
      const lines: string[] = [];
      while (oldLines > 0 || newLines > 0) {
        // An empty context line in the input still denotes one line on each side.
        const line = source[offset++] || ' ';
        if (line[0] !== '+') oldLines -= 1;
        if (line[0] !== '-') newLines -= 1;
        lines.push(line);
      }
      file.hunks.push({ oldStart: 1, oldLines: hunk.oldLines.length, newStart: 1, newLines: hunk.newLines.length, lines });
      file.anchors.push(hunk.context);
    }
    if (file.moveTo && file.hunks.every(hunk => hunk.lines.every(line => line[0] === ' '))) {
      file.hunks.length = 0;
      file.anchors.length = 0;
    }
  }
  return { files: boundToolDiffs(files) };
}

const terminalColors = [
  '#75715e', '#f92672', '#a6e22e', '#e6db74', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2',
  '#a6a69c', '#ff6188', '#b7ea46', '#fff27a', '#8be9fd', '#c9a7ff', '#b5fff3', '#ffffff',
];
const maxTerminalSpans = 4096;
// Consume an unterminated OSC too, so its payload cannot appear in the reader.
// eslint-disable-next-line no-control-regex -- ANSI escape sequences contain control bytes.
const terminalControls = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex -- Select Graphic Rendition starts with an ANSI control byte.
const renditionControl = /^(?:\x1b\[|\x9b)([\d;]*)m$/u;

type TerminalSpan = { start: number; end: number; color?: string; bold: boolean };

/** Project terminal output as text and fixed-palette styles, without creating links. */
export function terminalDisplay(source: string): { text: string; spans: TerminalSpan[] } {
  const pieces: string[] = [];
  const spans: TerminalSpan[] = [];
  let cursor = 0;
  let visibleLength = 0;
  let color: string | undefined;
  let bold = false;
  const append = (text: string) => {
    if (!text) return;
    pieces.push(text);
    if ((color || bold) && spans.length < maxTerminalSpans)
      spans.push({ start: visibleLength, end: visibleLength + text.length, color, bold });
    visibleLength += text.length;
  };
  for (const match of source.matchAll(terminalControls)) {
    append(source.slice(cursor, match.index));
    const control = match[0];
    cursor = match.index + control.length;
    const sgr = renditionControl.exec(control);
    if (!sgr) continue;

    const codes = sgr[1].split(';').map(Number);
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index];
      if (code === 0) {
        color = undefined;
        bold = false;
      } else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code === 39) color = undefined;
      else if (code >= 30 && code <= 37) color = terminalColors[code - 30];
      else if (code >= 90 && code <= 97) color = terminalColors[code - 90 + 8];
      else if (code === 38 || code === 48) {
        // Ignore extended palette parameters without treating them as flags.
        if (codes[index + 1] === 2) index += 4;
        else if (codes[index + 1] === 5) index += 2;
      }
    }
  }
  append(source.slice(cursor));
  return { text: pieces.join(''), spans };
}
