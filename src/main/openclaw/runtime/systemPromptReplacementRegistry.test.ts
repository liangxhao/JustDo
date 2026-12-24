import { describe, expect, it } from 'vitest';

import { PRODUCT_NAME } from '../../../shared/productMetadata';
import {
  mergeRegisteredSystemPromptReplacementRules,
  normalizePersistedSystemPromptReplacementRules,
  REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES,
} from './systemPromptReplacementRegistry';

const applyRegisteredRules = (prompt: string): string =>
  REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES.reduce(
    (result, rule) =>
      rule.enabled === false
        ? result
        : result.replace(new RegExp(rule.pattern, rule.flags), rule.replacement),
    prompt,
  );

const makeCustomRules = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `custom-${index}`,
    pattern: `old-${index}`,
    flags: 'g',
    replacement: `new-${index}`,
    enabled: true,
  }));

const publicSupportLine = 'Support: https://community.openclaw.ai/ (docs, Discord chat, GitHub bugs, and security reports are separate).';

const careGuidance = [
  '- Inspect and preserve/merge config/scheduler edits (crontab/systemd/nginx/shell rc/timers); replace whole files only when asked.',
  '- Reuse existing workspace repo checkouts (multi-PR batches too); for another checkout use its workflow or `git worktree add`.',
  '- Permission blocks: state what was blocked and why; give the smallest verified remediation.',
  '- User-supplied credentials: use/store as requested, complete the task, and factually acknowledge how they were used/stored without repeating values.',
  '- Group login/pairing: send short-lived codes and verification URLs only privately to the requester, then acknowledge in the group without them.',
];

const removedSections = [
  {
    title: 'Authorized Senders',
    body: ['Allowlisted senders: gateway-client. Allowlisted != owner.'],
    nextSection: [
      '## UI Presentation',
      '`show_widget`: author widgets using this turn\'s schema. pin=true saves to the dashboard; status=pinned means the widget is on the session dashboard. Follow result.presentation when present. Inline availability is per turn, including after restart.',
      'Inspect widgets in their chat/dashboard frame; do not open hosting URLs as browser pages. Verify the delivered interaction or say unverified.',
      '## Control UI Embed',
      'Keep embed guidance.',
    ],
  },
  {
    title: 'Control UI Side Chat',
    body: ['- Operator has a read-only Side chat for status/explanations; do not burn main-thread turns or spawn subagents (`sessions_spawn` is for delegated deliverables) merely to summarize status or re-explain recent work.'],
    nextSection: ['## Messaging', 'Keep messaging guidance.'],
  },
  {
    title: 'Care',
    body: [
      ...careGuidance,
      '- Channel/provider/credential setup: terminal `openclaw channels add <channel>` or `openclaw configure` masks secrets.',
    ],
    nextSection: ['## Runtime Context', 'Keep runtime context.'],
  },
];

describe('registered system prompt replacements', () => {
  it('keeps registered rules first and authoritative by id', () => {
    const customRule = makeCustomRules(1)[0];
    const merged = mergeRegisteredSystemPromptReplacementRules([
      customRule,
      {
        id: 'normalize-system-prompt-line-endings',
        pattern: 'override',
        flags: 'g',
        replacement: '',
        enabled: false,
      },
    ]);

    expect(merged).toEqual([
      ...REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES,
      customRule,
    ]);
  });

  it('enforces the custom rule limit without counting registered rules', () => {
    expect(mergeRegisteredSystemPromptReplacementRules(makeCustomRules(100)))
      .toHaveLength(REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES.length + 100);
    expect(() => mergeRegisteredSystemPromptReplacementRules(makeCustomRules(101)))
      .toThrow(/custom system prompt replacement rules cannot exceed 100/i);
  });

  it('normalizes final prompt line endings before applying other rules', () => {
    expect(applyRegisteredRules('first\r\nsecond\rlast')).toBe(
      'first\nsecond\nlast',
    );
  });

  it('preserves the content previously changed by retired rules', () => {
    const prompt = [
      '<version>sha256:9ca91d19ad880c94</version>',
      "If a skill's <version> differs from a previous turn, re-read its SKILL.md before using it.",
      "If a skill's <version> differs from a previous turn, re-read that skill before using it.",
      '## Runtime',
      'Runtime: agent=main | session=agent:main:chat:sample | host=DESKTOP | repo=C:\\project | os=Windows_NT | node=v24.18.0 | model=internal/model | shell=pwsh | channel=webchat',
      'Current model identity: internal/model. If asked what model you are, answer with this value for the current run.',
      'Reasoning: stream (hidden unless on/stream). Toggle /reasoning; /status shows Reasoning when enabled.',
      'You are in a WebChat direct conversation.',
      '- Reply in current session → automatically routes to the source channel (Signal, Telegram, etc.)',
      'If docs are silent/stale, say so and inspect GitHub source.',
      'Diagnosing issues: run `openclaw status` when possible; ask user only if blocked.',
      "Use OpenClaw's tools. Run OpenClaw now. Keep openclaw and OpenClaw.",
    ].join('\n');

    expect(applyRegisteredRules(prompt)).toBe(prompt);
  });

  const windowsRuntime = 'Runtime: agent=main | session=agent:main:chat:sample | host=DESKTOP | repo=C:\\project | os=Windows_NT 10.0.26300 (x64) | node=v24.22.1 | active_node=unknown | active_node_identity=unknown | model=provider/model | default_model=provider/default | shell=pwsh | channel=webchat | channel_capabilities=markdowndetails';
  const openRuntime = '<!-- OPENCLAW-RELOCATABLE-BOUNDARY -->';
  const closeRuntime = '<!-- /OPENCLAW-RELOCATABLE-BOUNDARY -->';

  it('keeps the requested Windows WebChat runtime fields inside the native relocation boundary', () => {
    const prompt = ['## Runtime', openRuntime, '', windowsRuntime, closeRuntime, windowsRuntime].join('\n');

    expect(applyRegisteredRules(prompt)).toBe([
      '## Runtime',
      openRuntime,
      '',
      'Runtime: session=agent:main:chat:sample | repo=C:\\project | os=Windows_NT | shell=pwsh | model=provider/model',
      closeRuntime,
      windowsRuntime,
    ].join('\n'));
  });

  it('compacts a Windows WebChat session without a Git repository', () => {
    const runtime = 'Runtime: agent=main | session=agent:main:chat:sample | os=Windows_NT | model=provider/model | shell=pwsh | channel=webchat | channel_capabilities=none';
    expect(applyRegisteredRules([openRuntime, '', runtime, closeRuntime].join('\n'))).toBe([
      openRuntime,
      '',
      'Runtime: session=agent:main:chat:sample | os=Windows_NT | shell=pwsh | model=provider/model',
      closeRuntime,
    ].join('\n'));
  });

  it('keeps other channels, non-Windows runtimes, known active nodes and ambiguous marker pairs', () => {
    const runtimeSection = (runtime: string) => [openRuntime, '', runtime, closeRuntime].join('\n');
    for (const prompt of [
      runtimeSection(windowsRuntime.replace('channel=webchat', 'channel=discord')),
      runtimeSection(windowsRuntime.replace('os=Windows_NT 10.0.26300 (x64)', 'os=Linux (x64)')),
      runtimeSection(windowsRuntime.replace('active_node=unknown', 'active_node=paired-device')),
      runtimeSection(windowsRuntime.replace('active_node_identity=unknown', 'active_node_identity=owner')),
      runtimeSection(windowsRuntime.replace('channel_capabilities=markdowndetails', 'channel_capabilities=inlinebuttons,markdowndetails')),
      runtimeSection(windowsRuntime.replace('model=provider/model', `model=provider/model${openRuntime}`)),
      [runtimeSection(windowsRuntime), runtimeSection(windowsRuntime)].join('\n'),
    ]) {
      expect(applyRegisteredRules(prompt)).toBe(prompt);
    }
  });

  it('changes only the native embed URL restriction without adding tool instructions', () => {
    const nativeGuidance = '`[embed ...]` renders inline bubbles on Control UI/webchat only (use regular links elsewhere; quote attributes; hosted Canvas refs/URLs or YouTube URLs only—never local/file:// or arbitrary URLs).';
    const prompt = [
      '## Control UI Embed',
      nativeGuidance,
      'Keep file and viewer authority with the host.',
      '## Messaging',
      'Keep messaging guidance.',
    ].join('\n');

    expect(applyRegisteredRules(prompt)).toBe(prompt.replace(nativeGuidance,
      '`[embed ...]` is for Control UI/webchat. Quote attributes. Use hosted Canvas refs/URLs, supported YouTube, or viewer-permitted HTTP(S). Use regular links elsewhere. No file://, local paths, or arbitrary loopback URLs.',
    ));
  });

  it('shortens WebChat delivery guidance while keeping attachment, HTML, and reply contracts', () => {
    const localHtml = '- Local HTML reports: publish the final file with `message(action=send, media=<path>)` to this conversation; omit target. Read permission is still required. `MEDIA:` does not authorize arbitrary HTML publication.';
    const native = [
      '## Assistant Output Directives',
      '- Media attachment: own line `MEDIA:<path-or-url>` per item; path is not prose.',
      localHtml,
      '- Directive starts line, plain text, outside fences/Markdown; never inline or wrapped.',
      '- Attached voice note: `[[audio_as_voice]]`.',
      '- Native reply starts with `[[reply_to_current]]`; explicit id only: `[[reply_to:<id>]]`.',
      '- Directives stripped before render; channel config controls delivery.',
      '## Control UI Embed',
      '`[embed ...]` renders inline bubbles on Control UI/webchat only (use regular links elsewhere; quote attributes; hosted Canvas refs/URLs or YouTube URLs only—never local/file:// or arbitrary URLs).',
      '- Attachments: `MEDIA:`; local HTML reports: `message(action=send, media=<path>)`.',
      '- Hosted doc (stage in profile-scoped root, prefer `ref`): `[embed ref="cv_123" title="Status" height="320" /]` or `url="/__openclaw__/canvas/documents/cv_123/index.html"`.',
      '- YouTube: `[embed url="https://www.youtube.com/watch?v=VIDEO_ID" title="Video" /]` (no widget needed).',
      '## Messaging',
      '- Current-session final text normally routes to source.',
    ].join('\n');

    const compact = applyRegisteredRules(native);

    expect(compact.length).toBeLessThan(native.length);
    expect(compact.match(/message\(action=send, media=<path>\)/g)).toHaveLength(1);
    expect(compact).toContain(localHtml);
    expect(compact).toContain('its own `MEDIA:<path-or-url>` line.');
    expect(compact).toContain('Keep directives on plain lines outside Markdown.');
    expect(compact).toContain('`[[audio_as_voice]]`');
    expect(compact).toContain('`[[reply_to_current]]` or `[[reply_to:<id>]]`');
    expect(compact).toContain('`[embed ref="cv_123" /]`');
    expect(compact).toContain('https://www.youtube.com/watch?v=VIDEO_ID');
    expect(compact).toContain('## Messaging\n- Current-session final text normally routes to source.');
  });

  it('names the product in the assistant identity', () => {
    expect(applyRegisteredRules('You are a personal assistant running inside OpenClaw.'))
      .toBe(`You are a personal assistant running inside ${PRODUCT_NAME}`);
  });

  it('adds progress card guidance to the native Execution Bias section', () => {
    const prompt = [
      '## Execution Bias',
      '- Act on actionable requests with available tools; policy and approvals gate risk, so do not pre-refuse or ask unneeded permission. Explicit skill gates, user instructions, prior authorization, safety, and tool policy stay authoritative.',
      '- Advance with tools or ask one blocking question; never stop at a plan when tools can act.',
      '- Retry weak/empty lookups with varied queries/paths/sources before concluding; live-check mutable facts (files, git, time, versions, services, processes, packages).',
      '- Ground final claims in evidence or a named blocker; on long work, send a brief update and continue.',
      '',
      '## Promised Work',
    ].join('\n');

    expect(applyRegisteredRules(prompt)).toContain(
      '- For complex tasks, use `progress_card` for updates when available.\n\n## Promised Work',
    );
  });

  it.each(['workspace', 'working directory'])('brands the native scratch hint for the %s', (location) => {
    const outputLocation = `tools.fs.workspaceOnly ON: outputs that file tools need to read or write later stay in ${location}, preferably `;
    const environmentGuidance = 'Keep the provided TMPDIR, TMP, and TEMP values so temporary files stay in owned scratch; avoid explicit /tmp paths.';
    const productScratchPath = `.${PRODUCT_NAME.toLowerCase()}/tmp/`;
    const prompt = [
      '## Workspace',
      outputLocation + '`.openclaw/tmp/`. ' + environmentGuidance,
      'Inspect existing output: .openclaw/tmp/report.txt',
    ].join('\n');

    expect(applyRegisteredRules(prompt)).toBe([
      '## Workspace',
      `${outputLocation}\`${productScratchPath}\`. ${environmentGuidance}`,
      'Inspect existing output: .openclaw/tmp/report.txt',
    ].join('\n'));
  });

  it.each(['C:\\Runtime\\docs', '/workspace/docs'])('routes documentation conditionally for %s', docsPath => {
    const localGuidance = 'OpenClaw behavior: docs first (`read`/local search); AGENTS/workspace/memory != product truth. Inspect source if silent/stale.';
    const document = ['## Documentation', `Docs: ${docsPath}`, 'Source: C:\\Runtime\\source'];
    const prompt = [
      '## Documentation',
      `Docs: ${docsPath} (mirror: https://docs.openclaw.ai)`,
      'Source: C:\\Runtime\\source',
      publicSupportLine,
      localGuidance,
      '## Runtime',
    ];

    const registered = applyRegisteredRules(prompt.join('\r\n'));
    expect(registered.split('\n').slice(0, document.length)).toEqual(document);
    expect(registered).toContain('use product_docs when exposed for product behavior and paths');
    expect(registered).toContain("if Docs above points to the installed runtime's bundled docs, read desktop/index.md under that path");
    expect(registered).toContain('Treat a project Docs directory as project reference, even if it has a similar index.');
    expect(registered).not.toContain('https://');
  });

  it.each([
    ['check `session_status` with `capabilities=true`, then ', 'check `session_status` with `capabilities=true` first.'],
    ['check ', 'use local docs when available and say what could not be checked.'],
  ])('rewrites a public index check with prefix %j', (prefix, nextCheck) => {
    const capabilityIntro = "Can't-do claims reflect session limits, not OpenClaw's: ";
    const diagnostic = ' Diagnose with `openclaw status` when possible.';
    const configGuidance = 'Config docs: docs/gateway/configuration(-reference).md.';
    const prompt = [
      '## Documentation',
      'Docs: https://docs.openclaw.ai',
      'Source: https://github.com/openclaw/openclaw',
      publicSupportLine,
      'OpenClaw behavior: docs mirror first when web exists; GitHub source if silent/stale; AGENTS/workspace/memory != product truth.',
      configGuidance,
      capabilityIntro + prefix + 'the docs index https://docs.openclaw.ai/llms.txt first.' + diagnostic,
      '## Runtime',
    ].join('\n');

    const registered = applyRegisteredRules(prompt);
    expect(registered).toContain(`${PRODUCT_NAME} behavior: use product_docs when exposed to read the bundled product guides.`);
    expect(registered).toContain(`Capability checks for this session: ${nextCheck}`);
    expect(registered).toContain('Product settings: use the current Settings UI');
    expect(registered).not.toMatch(/https:\/\/|desktop\/index\.md|`openclaw status`/);
  });

  it('keeps headingless plugin guidance after the native Care and Control sections', () => {
    const prefix = ['## Tool Call Style', '- `/approve` is user-only (never via shell/tool).'];
    const header = ['## OpenClaw Control', 'Do not invent commands.'];
    const recovery = 'Config recovery: if broken config or a missing setup tool blocks an explicit local repair, use existing file/exec permissions.';
    const updates = 'Updates, on explicit owner request only: identify the installation actually serving and follow its documented procedure.';
    const control = [
      ...header,
      'Config read: `gateway` (`config.get|config.schema.lookup`) when exposed; config writes require `openclaw`.',
      recovery,
      '`/openclaw` rescue only runs supported commands.',
      updates,
      'Remote hosts: verify it is not this Gateway, then use exec/SSH under normal approvals.',
    ];
    const suffix = ['Use the registered plugin tool for this operation.', '## Documentation'];
    const prompt = [...prefix, '## Care', ...careGuidance, ...control, ...suffix];

    expect(applyRegisteredRules(prompt.join('\n'))).toBe([...prefix, ...suffix].join('\n'));
    expect(applyRegisteredRules([...header, recovery, updates].join('\n'))).toBe('');
    const customSection = '## OpenClaw Control\nCustom project guidance.';
    expect(applyRegisteredRules(customSection)).toBe(customSection);
  });

  it.each(removedSections)('removes $title while preserving the next section', ({
    title,
    body,
    nextSection,
  }) => {
    expect(applyRegisteredRules([
      'Before',
      `## ${title}`,
      ...body,
      ...nextSection,
    ].join('\r\n'))).toBe(['Before', ...nextSection].join('\n'));
  });

  it.each([
    ['stream', '', true],
    ['stream', ' Toggle /reasoning; /status shows when enabled.', true],
    ['on', ' Toggle /reasoning; /status shows when enabled.', false],
    ['off', '', false],
  ])('handles the native %s reasoning line with suffix %j', (level, commands, remove) => {
    const guidance = `Reasoning=${level}; hidden unless on/stream.${commands}`;
    const prefix = ['## Runtime'];
    const suffix = ['Runtime: channel=webchat'];
    const prompt = [...prefix, guidance, ...suffix].join('\n');
    const expected = remove ? [...prefix, ...suffix].join('\n') : prompt;

    expect(applyRegisteredRules(prompt)).toBe(expected);
  });

  it('drops retired managed defaults from persisted rules and keeps all custom rules', () => {
    const custom = makeCustomRules(100);
    const incoming = normalizePersistedSystemPromptReplacementRules([
      ...REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES,
      ...[
        'remove-approve-command-guidance',
        'remove-approval-preview-guidance',
        'brand-webchat-direct-conversation',
      ].map(id => ({ ...custom[0], id })),
      ...custom,
    ]);

    expect(mergeRegisteredSystemPromptReplacementRules(incoming)).toEqual([
      ...REGISTERED_SYSTEM_PROMPT_REPLACEMENT_RULES,
      ...custom,
    ]);
  });
});
