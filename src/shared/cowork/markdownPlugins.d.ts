declare module 'markdown-it-task-lists' {
  import MarkdownIt from 'markdown-it';
  const plugin: MarkdownIt.PluginWithOptions<{ enabled?: boolean; label?: boolean }>;
  export default plugin;
}

declare module 'markdown-it-texmath' {
  import type MarkdownIt from 'markdown-it';

  type TexMathOptions = {
    engine: {
      renderToString: (tex: string, options?: Record<string, unknown>) => string;
    };
    delimiters?: string | string[];
    katexOptions?: Record<string, unknown>;
  };

  const markdownItTexMath: (md: MarkdownIt, options: TexMathOptions) => void;
  export default markdownItTexMath;
}
