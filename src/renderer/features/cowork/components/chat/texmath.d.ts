declare module 'markdown-it-texmath' {
  import type { KatexOptions } from 'katex';
  import type MarkdownIt from 'markdown-it';

  const texmath: MarkdownIt.PluginWithOptions<{
    engine: typeof import('katex');
    delimiters: string[];
    katexOptions: KatexOptions;
  }>;
  export default texmath;
}
