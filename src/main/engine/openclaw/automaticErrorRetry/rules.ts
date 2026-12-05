interface AutomaticErrorRetryRule {
  readonly id: string;
  readonly fixedPrompt: string;
}

export const REPEATED_TOOL_ERROR_CODE = 'openclaw_repeated_tool_error';
export const CONTEXT_OVERFLOW_ERROR_CODE = 'context_overflow';
export const SESSION_READER_FAILURE_CODE = 'session_reader_not_current';
export const SESSION_READER_RETRY_RULE_ID = 'session-reader-not-current';
export const TRANSCRIPT_PROJECTION_REBUILDING_CODE = 'session_transcript_projection_rebuilding';
export const REPLY_GENERATION_EXHAUSTED_CODE = 'reply_generation_exhausted';

const CONTINUE_SAVED_TASK = 'Continue the task requested in the saved user message from the current conversation and workspace state.';
const CONTINUE_SAVED_INPUT_PROMPT = [
  CONTINUE_SAVED_TASK,
  'Review completed work and verify the outcome of previous actions before deciding what needs to run next.',
  'If you cannot continue, explain what is complete, what remains, and the blocker.',
].join(' ');

export const AUTOMATIC_ERROR_RETRY_RULES: ReadonlyMap<string, AutomaticErrorRetryRule> = new Map([
  [REPEATED_TOOL_ERROR_CODE, {
    id: 'repeated-tool-error',
    fixedPrompt: [
      'The previous tool action repeatedly returned the same error.',
      'Do not repeat the failed call unchanged. Review the existing tool results, correct the arguments or choose another currently available method, and continue the original task.',
      'If you cannot continue, explain what is complete, what remains, and the blocker.',
      'Do not assume the failed operation had no side effects. Work on the original task without repeating this feedback.',
    ].join(' '),
  }],
  [CONTEXT_OVERFLOW_ERROR_CODE, {
    id: 'context-overflow',
    fixedPrompt: [
      'Continue the original task from the saved conversation and workspace state after the context limit interrupted the previous run.',
      'Review completed work and existing results before acting. Verify the outcome of any prior action that might have had side effects before retrying it.',
      'Read only relevant portions of files and limit command output to the details needed for the next step.',
      'If you cannot continue, explain what is complete, what remains, and the blocker.',
    ].join(' '),
  }],
  [SESSION_READER_FAILURE_CODE, {
    id: SESSION_READER_RETRY_RULE_ID,
    fixedPrompt: CONTINUE_SAVED_INPUT_PROMPT,
  }],
  [TRANSCRIPT_PROJECTION_REBUILDING_CODE, {
    id: 'transcript-projection-rebuilding',
    fixedPrompt: CONTINUE_SAVED_INPUT_PROMPT,
  }],
  [REPLY_GENERATION_EXHAUSTED_CODE, {
    id: 'reply-generation-exhausted',
    fixedPrompt: CONTINUE_SAVED_INPUT_PROMPT,
  }],
]);
