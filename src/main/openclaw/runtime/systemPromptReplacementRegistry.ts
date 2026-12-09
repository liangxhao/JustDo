import { PRODUCT_NAME, PRODUCT_NAME_LOWERCASE } from '../../../shared/productMetadata';
import {
  normalizeSystemPromptReplacementRules,
  SYSTEM_PROMPT_REPLACEMENT_MAX_RULES,
  type SystemPromptReplacementRule,
} from '../../../shared/prompts/systemPromptReplacements';

const RETIRED_PERSISTED_MANAGED_RULE_IDS = [
  'remove-approve-command-guidance',
  'remove-approval-preview-guidance',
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
      pattern:
        '^(?:Docs: https://docs\\.openclaw\\.ai|Source: https://github\\.com/openclaw/openclaw)[\\t ]*(?:\\n|$)',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'remove-public-docs-mirror-suffix',
      pattern: '^(Docs: .+?) \\(mirror: https://docs\\.openclaw\\.ai\\)$',
      flags: 'gm',
      replacement: '$1',
    },
    {
      id: 'remove-openclaw-control-section',
      // Stop at the next top-level section or actual EOF, not a multiline $.
      pattern:
        '^## OpenClaw Control[\\t ]*(?:\\n|$)[\\s\\S]*?(?=^#{1,2}[\\t ]|(?![\\s\\S]))',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'brand-openclaw-personal-assistant',
      pattern: 'You are a personal assistant running inside OpenClaw\\.',
      flags: 'g',
      replacement: `You are a personal assistant whose core capabilities are developed by ${PRODUCT_NAME}. OpenClaw only provides the runtime.`,
    },
    {
      id: 'remove-authorized-senders-section',
      pattern:
        '^## Authorized Senders[\\t ]*(?:\\n|$)[\\s\\S]*?(?=^#{1,2}[\\t ]|(?![\\s\\S]))',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'describe-supported-embed-urls',
      pattern:
        '^`\\[embed \\.\\.\\.\\]` renders inline bubbles on Control UI/webchat only \\(use regular links elsewhere; quote attributes; hosted Canvas refs/URLs or YouTube URLs only—never local/file:// or arbitrary URLs\\)\\.$',
      flags: 'gm',
      replacement:
        '`[embed ...]` renders inline bubbles on Control UI/webchat only. Quote attributes and use hosted Canvas refs/URLs, supported YouTube URLs or viewer-permitted HTTP(S) webpage URLs. Use regular links elsewhere. Never use file://, local filesystem paths or arbitrary loopback URLs.',
    },
    {
      id: 'remove-control-ui-side-chat-section',
      pattern:
        '^## Control UI Side Chat[\\t ]*(?:\\n|$)[\\s\\S]*?(?=^#{1,2}[\\t ]|(?![\\s\\S]))',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'remove-care-section',
      pattern:
        '^## Care[\\t ]*(?:\\n|$)[\\s\\S]*?(?=^#{1,2}[\\t ]|(?![\\s\\S]))',
      flags: 'gm',
      replacement: '',
    },
    {
      id: 'brand-webchat-direct-conversation',
      pattern: 'You are in a WebChat direct conversation\\b',
      flags: 'g',
      replacement: `You are in a ${PRODUCT_NAME} direct conversation`,
    },
    {
      id: 'brand-runtime-temp-path',
      pattern: '\\.openclaw/tmp/',
      flags: 'g',
      replacement: `.${PRODUCT_NAME_LOWERCASE}/tmp/`,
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
