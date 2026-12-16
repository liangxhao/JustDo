import type { editor } from 'monaco-editor';

export const VS_CODE_MONOKAI_COLORS = {
  background: '#272822',
  foreground: '#F8F8F2',
  lineHighlight: '#3E3D32',
  selection: '#878B9180',
  cursor: '#F8F8F0',
  lineNumber: '#90908A',
  lineNumberActive: '#C2C2BF',
  whitespace: '#464741',
  comment: '#88846F',
  string: '#E6DB74',
  number: '#AE81FF',
  keyword: '#F92672',
  type: '#66D9EF',
  function: '#A6E22E',
  parameter: '#FD971F',
  addedBackground: '#4B661680',
  removedBackground: '#90274A70',
  scrollbarThumb: '#75715E',
  border: '#414339',
  backgroundMuted: '#34352F',
} as const;

export const VS_CODE_MONOKAI_FONT_FAMILY = "Consolas, 'Courier New', monospace";
export const VS_CODE_MONOKAI_FONT_SIZE = 12;
export const VS_CODE_MONOKAI_LINE_HEIGHT = 18;
export const VS_CODE_MONOKAI_THEME_ID = 'chat-diff-monokai';

const palette = VS_CODE_MONOKAI_COLORS;
const tokenColor = (color: string): string => color.slice(1);

export const VS_CODE_MONOKAI_THEME: editor.IStandaloneThemeData = {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: tokenColor(palette.foreground), background: tokenColor(palette.background) },
    { token: 'comment', foreground: tokenColor(palette.comment) },
    { token: 'string', foreground: tokenColor(palette.string) },
    { token: 'number', foreground: tokenColor(palette.number) },
    { token: 'keyword', foreground: tokenColor(palette.keyword) },
    { token: 'operator', foreground: tokenColor(palette.keyword) },
    { token: 'type', foreground: tokenColor(palette.type), fontStyle: 'italic' },
    { token: 'type.identifier', foreground: tokenColor(palette.type), fontStyle: 'italic' },
    { token: 'function', foreground: tokenColor(palette.function) },
    { token: 'variable.parameter', foreground: tokenColor(palette.parameter), fontStyle: 'italic' },
    { token: 'tag', foreground: tokenColor(palette.keyword) },
    { token: 'attribute.name', foreground: tokenColor(palette.function) },
  ],
  colors: {
    'editor.background': palette.background,
    'editor.foreground': palette.foreground,
    'editor.lineHighlightBackground': palette.lineHighlight,
    'editor.selectionBackground': palette.selection,
    'editorCursor.foreground': palette.cursor,
    'editorGutter.background': palette.background,
    'editorLineNumber.activeForeground': palette.lineNumberActive,
    'editorLineNumber.foreground': palette.lineNumber,
    'editorWhitespace.foreground': palette.whitespace,
    'diffEditor.insertedTextBackground': palette.addedBackground,
    'diffEditor.removedTextBackground': palette.removedBackground,
    'diffEditor.diagonalFill': palette.border,
    'diffEditor.border': palette.backgroundMuted,
    'scrollbar.shadow': '#00000098',
    'scrollbarSlider.background': palette.scrollbarThumb + '66',
    'scrollbarSlider.hoverBackground': palette.scrollbarThumb + '99',
    'scrollbarSlider.activeBackground': '#99947CAA',
  },
};
