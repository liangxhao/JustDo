// The locked OpenClaw SDK exports this public facade without declarations.
declare module 'openclaw/plugin-sdk/text-utility-runtime' {
  export const DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS: number;
  export function estimateToolResultTextChars(text: string, options?: { minimumRawWeight?: number }): number;
  export function resolveLiveToolResultMaxChars(params: { contextWindowTokens: number }): number;
}
