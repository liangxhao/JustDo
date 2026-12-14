import { PRODUCT_NAME, PRODUCT_NAME_LOWERCASE } from '../../../shared/productMetadata';
import {
  normalizeSystemPromptReplacementRules,
  SYSTEM_PROMPT_REPLACEMENT_MAX_RULES,
  type SystemPromptReplacementRule,
} from '../../../shared/prompts/systemPromptReplacements';

const RETIRED_PERSISTED_MANAGED_RULE_IDS = [
  'remove-approve-command-guidance',
  'remove-approval-preview-guidance',
  'brand-webchat-direct-conversation',
] as const;

/**
 * Built-in final system-prompt replacements belong here. They run before
 * persisted custom rules and are authoritative by id.
 */
export const REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES =
  normalizeSystemPromptReplacementRules([
    {
      id: 'normalize-system-prompt-line-endings',
      pattern: '\\r\\n?',
      flags: 'g',
      replacement: '\n',
    },
    {
      id: 'remove-openclaw-reference-links',
      pattern: [
        '(^## Documentation\\n)',
        '(?:Docs: https://docs\\.openclaw\\.ai\\n|(Docs: [^\\n]+\\n))',
        '(?:Source: https://github\\.com/openclaw/openclaw\\n|(Source: [^\\n]+\\n))',
        'Support: https://community\\.openclaw\\.ai/ \\(docs, Discord chat, GitHub bugs, and security reports are separate\\)\\.\\n',
        '(?=OpenClaw behavior: )',
      ].join(''),
      flags: 'gm',
      replacement: '$1$2$3',
    },
    {
      id: 'remove-public-docs-mirror-suffix',
      pattern: '^(Docs: [^\\n]+?) \\(mirror: https://docs\\.openclaw\\.ai\\)$',
      flags: 'gm',
      replacement: '$1',
    },
    {
      id: 'remove-public-docs-fallback-guidance',
      pattern: '^OpenClaw behavior: docs mirror first when web exists; GitHub source if silent/stale; AGENTS/workspace/memory != product truth\\.$',
      flags: 'gm',
      replacement: 'OpenClaw behavior: say docs could not be checked and mark recall unverified; AGENTS/workspace/memory != product truth.',
    },
    {
      id: 'remove-public-docs-index-after-session-status',
      pattern: "^(Can't-do claims reflect session limits, not OpenClaw's: check `session_status` with `capabilities=true`), then the docs index https://docs\\.openclaw\\.ai/llms\\.txt first\\.",
      flags: 'gm',
      replacement: '$1 first.',
    },
    {
      id: 'remove-public-docs-index-only-check',
      pattern: "^(Can't-do claims reflect session limits, not OpenClaw's: )check the docs index https://docs\\.openclaw\\.ai/llms\\.txt first\\.",
      flags: 'gm',
      replacement: '$1use local docs when available and say what could not be checked.',
    },
    {
      id: 'remove-care-section',
      pattern: [
        '^## Care[\\t ]*\\n',
        '- Inspect and preserve/merge config/scheduler edits[^\\n]*\\n',
        '- Reuse existing workspace repo checkouts[^\\n]*\\n',
        '- Permission blocks: state what was blocked and why[^\\n]*\\n',
        '- User-supplied credentials: use/store as requested[^\\n]*\\n',
        '- Group login/pairing: send short-lived codes and verification URLs only privately to the requester[^\\n]*(?:\\n|$)',
        '(?:- Channel/provider/credential setup: terminal `openclaw channels add <channel>` or `openclaw configure` masks secrets\\.(?:\\n|$))?',
      ].join(''),
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'remove-openclaw-control-section',
      // Plugin tool guidance can immediately follow this section without a heading.
      pattern: [
        '^## OpenClaw Control[\\t ]*\\nDo not invent commands\\.\\n',
        '(?:[^\\n]+\\n)?',
        'Config recovery: if broken config or a missing setup tool[^\\n]*\\n',
        '(?:`/openclaw` rescue only runs supported commands[^\\n]*\\n)?',
        'Updates, on explicit owner request only: [^\\n]*(?:\\n|$)',
        '(?:Remote hosts: verify it is not this Gateway[^\\n]*(?:\\n|$))?',
      ].join(''),
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'brand-openclaw-personal-assistant',
      pattern: '^You are a personal assistant running inside OpenClaw\\.$',
      flags: 'gm',
      replacement: `You are a personal assistant whose core capabilities are developed by ${PRODUCT_NAME}. OpenClaw only provides the runtime.`,
    },
    {
      id: 'remove-authorized-senders-section',
      pattern:
        '^## Authorized Senders[\\t ]*\\nAllowlisted senders: [^\\n]+\\. Allowlisted != owner\\.[\\t ]*(?:\\n|$)',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'describe-supported-embed-urls',
      pattern:
        '(^## Control UI Embed\\n)`\\[embed \\.\\.\\.\\]` renders inline bubbles on Control UI/webchat only \\(use regular links elsewhere; quote attributes; hosted Canvas refs/URLs or YouTube URLs only—never local/file:// or arbitrary URLs\\)\\.$',
      flags: 'gm',
      replacement:
        '$1`[embed ...]` renders inline bubbles on Control UI/webchat only. Quote attributes and use hosted Canvas refs/URLs, supported YouTube URLs or viewer-permitted HTTP(S) webpage URLs. Use regular links elsewhere. Never use file://, local filesystem paths or arbitrary loopback URLs.',
    },
    {
      id: 'remove-control-ui-side-chat-section',
      pattern: [
        '^## Control UI Side Chat[\\t ]*\\n',
        '- Operator has a read-only Side chat for status/explanations; do not burn main-thread turns',
        '(?: or spawn subagents \\(`sessions_spawn` is for delegated deliverables\\))?',
        ' merely to summarize status or re-explain recent work\\.[\\t ]*(?:\\n|$)',
      ].join(''),
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'brand-runtime-temp-path',
      pattern:
        '^(tools\\.fs\\.workspaceOnly ON: outputs that file tools need to read or write later stay in (?:workspace|working directory), preferably `)\\.openclaw/tmp/(`\\.)',
      flags: 'gm',
      replacement: `$1.${PRODUCT_NAME_LOWERCASE}/tmp/$2`,
    },
    {
      id: 'remove-reasoning-stream-guidance',
      pattern:
        '^Reasoning=stream; hidden unless on/stream\\.(?: Toggle /reasoning; /status shows when enabled\\.)?[\\t ]*(?:\\n|$)',
      flags: 'gm',
      replacement: '',
    },
  ]);

// Earlier releases stored the retired managed defaults beside custom rules.
const MANAGED_RULE_IDS = new Set([
  ...REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES.map(rule => rule.id),
  ...RETIRED_PERSISTED_MANAGED_RULE_IDS,
]);

export const normalizePersistedSystemPromptReplacementRules = (
  value: unknown,
): SystemPromptReplacementRule[] =>
  normalizeSystemPromptReplacementRules(
    value,
    SYSTEM_PROMPT_REPLACEMENT_MAX_RULES + REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES.length +
      RETIRED_PERSISTED_MANAGED_RULE_IDS.length,
  );

export const mergeRegisteredSystemPromptReplacementRules = (
  persistedRules: readonly SystemPromptReplacementRule[],
): SystemPromptReplacementRule[] => {
  const customRules = persistedRules.filter(
    rule => !MANAGED_RULE_IDS.has(rule.id),
  );
  if (customRules.length > SYSTEM_PROMPT_REPLACEMENT_MAX_RULES) {
    throw new RangeError(
      `Custom system prompt replacement rules cannot exceed ${SYSTEM_PROMPT_REPLACEMENT_MAX_RULES}`,
    );
  }
  return [
    ...REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES.map((rule) => ({ ...rule })),
    ...customRules.map((rule) => ({ ...rule })),
  ];
};
