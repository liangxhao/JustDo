import { isNativeToolDispatcherName } from '../plugins/nativeIds';

/**
 * Tool titles from OpenClaw's canonical tool-display.json.
 *
 * Keep this projection aligned with the OpenClaw version locked in package.json;
 * JustDo must not invent aliases or product-specific tool titles here.
 */
const OPENCLAW_TOOL_TITLES: Readonly<Record<string, string>> = {
  bash: 'Bash',
  computer: 'Computer',
  mobile_ui: 'Mobile UI',
  screen: 'Screen',
  terminal: 'Terminal',
  portal: 'Portal',
  process: 'Process',
  gateway_process: 'Background Shell',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  attach: 'Attach',
  api: 'API',
  browser: 'Browser',
  canvas: 'Canvas',
  dashboard: 'Dashboard',
  nodes: 'Nodes',
  cron: 'Cron',
  get_goal: 'Get Goal',
  create_goal: 'Create Goal',
  update_goal: 'Update Goal',
  progress_card: 'Progress Card',
  ask_user: 'Ask User',
  secrets: 'Secrets',
  suggest_task: 'Suggest Task',
  dismiss_task: 'Dismiss Task',
  skill_workshop: 'Skill Workshop',
  openclaw: 'OpenClaw',
  gateway: 'Gateway',
  exec: 'Exec',
  dispatch_action: 'Tool Call',
  tool_call: 'Tool Call',
  tool_call_update: 'Tool Call',
  session_status: 'Session Status',
  github_publish: 'GitHub Publish',
  github_identity_status: 'GitHub Identity Status',
  sessions: 'Session Settings',
  sessions_list: 'Sessions',
  conversations_list: 'Conversations',
  conversations_send: 'Conversation Send',
  conversations_turn: 'Conversation Turn',
  sessions_send: 'Session Send',
  sessions_history: 'Session History',
  sessions_search: 'Session Search',
  transcripts: 'Transcripts',
  sessions_spawn: 'Sub-agent',
  agents_wait: 'Wait for Agents',
  structured_output: 'Structured Output',
  subagents: 'Subagents',
  agents_list: 'Agents',
  memory_search: 'Memory Search',
  memory_get: 'Memory Get',
  web_search: 'Web Search',
  web_fetch: 'Web Fetch',
  code_execution: 'Code Execution',
  message: 'Message',
  apply_patch: 'Apply Patch',
  image: 'Image',
  view_image: 'View Image',
  image_generate: 'Image Generation',
  music_generate: 'Music Generation',
  video_generate: 'Video Generation',
  pdf: 'PDF',
  sessions_yield: 'Yield',
  tts: 'TTS',
};

// Mirrors OpenClaw src/agents/tool-display-common.ts for tools without an
// explicit entry in the canonical display resource.
function defaultTitle(name: string): string {
  const cleaned = name.replace(/_/g, ' ').trim();
  if (!cleaned) return 'Tool';

  return cleaned
    .split(/\s+/)
    .map(part =>
      part.length <= 2 && part.toUpperCase() === part
        ? part
        : `${part.charAt(0).toUpperCase()}${part.slice(1)}`,
    )
    .join(' ');
}

export function resolveToolDisplay(toolName: string): { title: string } {
  const name = toolName.trim() || 'tool';
  const key = name.toLowerCase();
  const title = Object.prototype.hasOwnProperty.call(OPENCLAW_TOOL_TITLES, key)
    ? OPENCLAW_TOOL_TITLES[key]
    : defaultTitle(name);
  return { title };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function compactToolDisplayText(text: string): string {
  const compact = text.trim().replace(/\s+/g, ' ');
  return compact.length <= 160 ? compact : `${compact.slice(0, 159)}…`;
}

export function toolDisplayTarget(toolName: string, inputValue: unknown): string {
  const input = record(inputValue);
  // Native titles often repeat the tool name and must not hide its arguments.
  // Only select a concrete target; otherwise the timeline previews the full input.
  const name = toolName.toLowerCase();
  if (name === 'browser') {
    const request = Object.keys(record(input.request)).length ? record(input.request) : input;
    const parts = [
      request.kind ?? input.action,
      request.ref,
      request.text,
      request.url ?? input.targetUrl ?? input.url,
    ];
    const values = parts.filter(
      (value): value is string => typeof value === 'string' && Boolean(value.trim()),
    );
    if (values.length > 1) return compactToolDisplayText(values.join(' · '));
  }
  if (isNativeToolDispatcherName(name)) {
    const target = input.tool ?? input.name ?? input.toolName ?? input.id;
    const args = input.arguments ?? input.args ?? input.input;
    if (typeof target === 'string' && !isNativeToolDispatcherName(target.toLowerCase()) && args !== undefined) {
      const nested = toolDisplayTarget(target, args);
      return compactToolDisplayText(`${target} · ${nested || JSON.stringify(args)}`);
    }
  }
  const candidates = [
    input.command,
    input.cmd,
    input.path,
    input.file_path,
    input.filePath,
    patchOperations(inputValue)[0]?.path,
    input.query,
    input.pattern,
    input.url,
    input.code,
  ];
  const value = candidates.find(value => typeof value === 'string' && value.trim());
  if (typeof value !== 'string') return '';
  const range = ['read', 'read_file'].includes(name)
    ? ['offset', 'limit'].flatMap(key =>
        typeof input[key] === 'number' ? [`${key} ${input[key]}`] : [],
      )
    : [];
  return compactToolDisplayText([value, ...range].join(' · '));
}

export function patchOperations(
  input: unknown,
): Array<{ path: string; added: number; removed: number }> {
  const args = record(input);
  const patch = typeof input === 'string' ? input : (args.patch ?? args.input);
  if (typeof patch !== 'string' || patch.length > 120_000 || !patch.startsWith('*** Begin Patch'))
    return [];
  const operations: Array<{ path: string; added: number; removed: number }> = [];
  let current: (typeof operations)[number] | undefined;
  for (const line of patch.split('\n')) {
    const match = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    if (match) {
      current = { path: match[1], added: 0, removed: 0 };
      operations.push(current);
    } else if (current && line.startsWith('+')) current.added++;
    else if (current && line.startsWith('-')) current.removed++;
  }
  return operations;
}
