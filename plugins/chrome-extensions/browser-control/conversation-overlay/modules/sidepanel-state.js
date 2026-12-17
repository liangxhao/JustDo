import { sidePanelText as t } from './sidepanel-i18n.js';
import {
  foldChromeExtensionEntries,
  hasChromeProcessFoldText,
  isChromeQuestionTool,
  isOmittedChromeDeliveryText,
} from './sidepanel-stream.js';

const TOOL_TITLES = {
  api: 'API',
  apply_patch: 'Apply Patch',
  ask_user: 'Ask User',
  agents_list: 'Agents',
  agents_wait: 'Wait for Agents',
  attach: 'Attach',
  bash: 'Bash',
  browser: 'Browser',
  canvas: 'Canvas',
  code_execution: 'Code Execution',
  computer: 'Computer',
  conversations_list: 'Conversations',
  conversations_send: 'Conversation Send',
  conversations_turn: 'Conversation Turn',
  create_goal: 'Create Goal',
  cron: 'Cron',
  dashboard: 'Dashboard',
  dismiss_task: 'Dismiss Task',
  edit: 'Edit',
  exec: 'Exec',
  get_goal: 'Get Goal',
  github_identity_status: 'GitHub Identity Status',
  github_publish: 'GitHub Publish',
  image: 'Image',
  image_generate: 'Image Generation',
  memory_get: 'Memory Get',
  memory_search: 'Memory Search',
  message: 'Message',
  mobile_ui: 'Mobile UI',
  music_generate: 'Music Generation',
  nodes: 'Nodes',
  pdf: 'PDF',
  process: 'Process',
  todo_write: 'Update todo list',
  read: 'Read',
  screen: 'Screen',
  secrets: 'Secrets',
  session_status: 'Session Status',
  sessions: 'Session Settings',
  sessions_history: 'Session History',
  sessions_list: 'Sessions',
  sessions_search: 'Session Search',
  sessions_send: 'Session Send',
  sessions_spawn: 'Sub-agent',
  sessions_yield: 'Yield',
  structured_output: 'Structured Output',
  subagents: 'Subagents',
  suggest_task: 'Suggest Task',
  skill_workshop: 'Skill Workshop',
  terminal: 'Terminal',
  tool_call: 'Tool Call',
  tool_call_update: 'Tool Call',
  transcripts: 'Transcripts',
  tts: 'TTS',
  update_goal: 'Update Goal',
  video_generate: 'Video Generation',
  view_image: 'View Image',
  web_fetch: 'Web Fetch',
  web_search: 'Web Search',
  write: 'Write',
};

/** Rich presentation is an optional browser view, never the core execution history. */
export function chromeDisplayThread(thread) {
  const display = thread?.chrome?.display;
  return display?.id === thread.id && Array.isArray(display.turns)
    ? { ...display, status: thread.status } : { id: thread.id, status: thread.status, turns: [] };
}

export function isSettledTurnNotification(params) {
  const turn = params?.turn;
  return (
    typeof params?.threadId === 'string' &&
    typeof turn?.id === 'string' &&
    (!params.turnId || params.turnId === turn.id) &&
    ['completed', 'failed', 'interrupted'].includes(turn.status) &&
    turn.executionSettled !== false &&
    !turn.error?.message?.startsWith('EXECUTION_UNKNOWN:')
  );
}

export function isCurrentThreadRunning(activeThreadId, selectedThreadId) {
  return Boolean(activeThreadId) && activeThreadId === selectedThreadId;
}

export function shouldShowTurnError(completedThreadId, selectedThreadId, refreshApplied, display, errorMessage) {
  if (!refreshApplied || completedThreadId !== selectedThreadId) return false;
  const items = display?.turns?.at(-1)?.items ?? [];
  return !items.some(item => isRunErrorMessage(item) &&
    typeof item.text === 'string' && item.text.trim() === errorMessage?.trim());
}

function isRunErrorMessage(item) {
  return (item.type === 'agentMessage' || item.type === 'systemMessage') &&
    (item.display?.stopReason === 'error' || item.display?.nativeFailure === true);
}

export function formatSidePanelValue(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function toolInputSummary(value) {
  const compact = formatSidePanelValue(value).trim().replace(/\s+/g, ' ');
  if (!compact) return '';
  return compact.length <= 160 ? compact : `${compact.slice(0, 159)}…`;
}

function toolRecord(value) {
  if (typeof value === 'string') {
    if (!value.trimStart().startsWith('{')) return;
    try { value = JSON.parse(value); } catch { return; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function questionPresentation(item, input) {
  const questions = item.questionResult?.questions ?? input?.questions;
  if (!Array.isArray(questions) || !questions.length || questions.length > 8 || questions.some(question =>
    typeof question?.id !== 'string' || !question.id || typeof question.question !== 'string')) return;
  if (new Set(questions.map(question => question.id)).size !== questions.length) return;
  const result = item.questionResult ?? toolRecord(item.output);
  if (item.status !== 'completed') return { questions };
  const answers = result?.answers ?? result?.response?.answers;
  if (!Array.isArray(answers) || answers.length !== questions.length || answers.some(answer =>
    typeof answer?.id !== 'string' || !Array.isArray(answer.selected) ||
    answer.selected.some(value => typeof value !== 'string') ||
    (answer.custom !== undefined && typeof answer.custom !== 'string'))) return;
  const byId = new Map(answers.map(answer => [answer.id, answer]));
  if (questions.some(question => !byId.has(question.id))) return;
  return { questions, answers: questions.map(question => byId.get(question.id)) };
}

export function toolDisplayTitle(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) return 'Tool';
  const canonical = TOOL_TITLES[name.toLowerCase()];
  if (canonical) return canonical;
  return name
    .replace(/_/g, ' ')
    .split(/\s+/)
    .map(part =>
      part.length <= 2 && part.toUpperCase() === part
        ? part
        : `${part.charAt(0).toUpperCase()}${part.slice(1)}`,
    )
    .join(' ');
}

const ENDED_PROCESS_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'aborted',
]);
const COMPACTION_KINDS = new Set(['compaction', 'compaction-status', 'compaction-skipped']);

function displayKey(turnKey, item, index, role) {
  if (typeof item.displayKey === 'string' && item.displayKey) {
    return JSON.stringify([turnKey, role, item.displayKey, '', 0]);
  }
  const source = item.display?.sourceId;
  const identity = source || (role === 'tool' && item.toolUseId) || item.id || index;
  return JSON.stringify([
    turnKey,
    role,
    identity,
    item.display?.sourceSegmentId || '',
    source ? (item.display.sourceIndex ?? 0) : 0,
    ...(role === 'tool' && source ? [item.toolUseId || ''] : []),
  ]);
}

function rawContent(item) {
  if (!Array.isArray(item.attachments) || item.attachments.length === 0) return item.rawMessage;
  const raw = item.rawMessage ?? {};
  const attachments = item.attachments.flatMap(attachment => typeof attachment?.source === 'string' ? [{
    type: 'attachment',
    attachment: {
      url: attachment.source,
      label: attachment.name,
      mimeType: attachment.mediaType,
      kind: attachment.mediaType?.startsWith('image/') ? 'image' : 'document',
    },
  }] : []);
  return { ...raw, content: [...(Array.isArray(raw.content) ? raw.content : []), ...attachments] };
}

function compactionMessage(item) {
  const raw = item.rawMessage;
  const nested = raw?.message && typeof raw.message === 'object' ? raw.message : raw;
  const marker = nested?.compaction;
  const kind = item.display?.kind ?? marker?.kind;
  if (!COMPACTION_KINDS.has(kind)) return null;
  return (
    raw ?? {
      role: 'system',
      content: '',
      compaction: { kind, ...(item.display?.phase ? { phase: item.display.phase } : {}) },
    }
  );
}

function liveProcessRange(items) {
  let end = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if ((item.type === 'userMessage' && !item.pendingInput) ||
      item.type === 'phaseBoundary' || item.display?.kind === 'phase-boundary') {
      return { start: index + 1, end };
    }
    if (end < 0 && (isRunErrorMessage(item) || (
      item.type === 'agentMessage' && item.display?.kind !== 'unsupported-content' &&
      typeof item.text === 'string' && hasChromeProcessFoldText(item)
    ))) {
      end = index;
    }
  }
  return { start: 0, end };
}

export function messagesFromThread(thread, options = {}) {
  const entries = [];
  const keyOccurrences = new Map();
  const turns = thread?.turns ?? [];
  const protectTrailingTurn = options.protectTrailingTurn === true || Boolean(thread?.activity);
  // A queued input can occupy the trailing turn while an earlier run is idle.
  // The stream's explicit process mode still protects an earlier live turn.
  const protectedTurnIndex = protectTrailingTurn ? turns.length - 1 : -1;
  for (const [turnIndex, turn] of turns.entries()) {
    const turnKey = turn.id || `${thread?.id || 'thread'}-turn-${turnIndex}`;
    const items = turn.items ?? [];
    const liveRange = turn.processMode !== 'failed' &&
      (turn.processMode === 'live' || turnIndex === protectedTurnIndex)
      ? liveProcessRange(items)
      : null;
    const itemKey = (item, index, role) => {
      const base = displayKey(turnKey, item, index, role);
      const occurrence = keyOccurrences.get(base) ?? 0;
      keyOccurrences.set(base, occurrence + 1);
      // A native message owner may emit several visible sidecars. Unknown
      // duplicate shapes still need distinct display rows, never a guessed owner.
      return occurrence ? `${base}:occurrence:${occurrence}` : base;
    };
    let processes = [];
    const flushProcesses = () => {
      if (!processes.length) return;
      const thinkingCount = processes.filter(item => item.type === 'thinking').length;
      const toolCount = processes.filter(item => item.type === 'tool').length;
      entries.push({
        role: 'process',
        key: `process:${processes[0].key}`,
        running: false,
        thinkingCount,
        toolCount,
        errorCount: processes.filter(item => item.isError || item.status === 'failed').length,
        interruptedCount: processes.filter(item =>
          ['cancelled', 'interrupted', 'aborted'].includes(item.status),
        ).length,
        items: processes,
      });
      processes = [];
    };
    const addProcess = (process, index) => {
      // Historical reasoning is a display segment, not an execution outcome.
      // A Tool without a known result/status remains directly accessible.
      if (
        (!liveRange || index < liveRange.start || index < liveRange.end) && !process.display?.keepVisible &&
        (ENDED_PROCESS_STATUSES.has(process.status) ||
          (process.type === 'thinking' && process.status === undefined))
      ) {
        processes.push(process);
      } else {
        flushProcesses();
        entries.push({ role: 'live-process', key: process.key, item: process });
      }
    };
    for (const [itemIndex, item] of items.entries()) {
      const compaction = compactionMessage(item);
      const rawMessage = rawContent(item);
      if (item.display?.kind === 'unsupported-content') {
        flushProcesses();
        entries.push({
          role: 'system',
          key: itemKey(item, itemIndex, 'system'),
          text: t('desktopContent'),
          display: { ...item.display, keepVisible: true },
        });
      } else if (item.display?.kind === 'phase-boundary') {
        flushProcesses();
        entries.push({
          role: 'phase-boundary',
          key: itemKey(item, itemIndex, 'phase'),
          text: typeof item.text === 'string' ? item.text : '',
        });
      } else if (item.display?.kind === 'todo-progress' && Array.isArray(item.display.tasks)) {
        flushProcesses();
        entries.push({ role: 'todo-progress', key: itemKey(item, itemIndex, 'todo-progress'), tasks: item.display.tasks });
      } else if (compaction) {
        flushProcesses();
        entries.push({
          role: 'compaction',
          key: itemKey(item, itemIndex, 'compaction'),
          status: item.status,
          rawMessage: compaction,
          ...(item.display ? { display: item.display } : {}),
        });
      } else if (item.type === 'userMessage') {
        flushProcesses();
        const text = (item.content ?? [])
          .filter(content => content?.type === 'text' && typeof content.text === 'string')
          .map(content => content.text)
          .join('\n');
        if (text || rawMessage)
          entries.push({
            role: 'user',
            key: itemKey(item, itemIndex, 'user'),
            text,
            ...(item.id ? { id: item.id } : {}),
            ...(item.pendingInput ? { pendingInput: item.pendingInput } : {}),
            ...(rawMessage ? { rawMessage } : {}),
            ...(item.display ? { display: item.display } : {}),
          });
      } else if (item.type === 'agentMessage' && typeof item.text === 'string') {
        if (isOmittedChromeDeliveryText(item)) continue;
        flushProcesses();
        entries.push({
          role: 'assistant',
          key: itemKey(item, itemIndex, 'assistant'),
          turnIndex,
          text: item.text,
          ...(typeof item.status === 'string' ? { status: item.status } : {}),
          ...(item.id ? { id: item.id } : {}),
          ...(rawMessage ? { rawMessage } : {}),
          ...(item.display ? { display: item.display } : {}),
        });
      } else if (item.type === 'systemMessage' && typeof item.text === 'string') {
        flushProcesses();
        entries.push({
          role: 'system',
          key: itemKey(item, itemIndex, 'system'),
          text: item.text,
          ...(item.id ? { id: item.id } : {}),
          ...(rawMessage ? { rawMessage } : {}),
          ...(item.display ? { display: item.display } : {}),
        });
      } else if (item.type === 'phaseBoundary') {
        flushProcesses();
        entries.push({
          role: 'phase-boundary',
          key: itemKey(item, itemIndex, 'phase'),
          text: typeof item.text === 'string' ? item.text : '',
        });
      } else if (item.type === 'reasoning') {
        const text = [...(item.summary ?? []), ...(item.content ?? [])]
          .filter(value => typeof value === 'string' && value)
          .join('\n');
        if (text)
          addProcess({
            key: itemKey(item, itemIndex, 'thinking'),
            id: item.id,
            type: 'thinking',
            text,
            title: t('thinking'),
            status: item.status,
            ...(item.display ? { display: item.display } : {}),
          }, itemIndex);
      } else if (item.type === 'toolCall') {
        const input = toolRecord(item.input);
        const inputTitle = typeof input?.title === 'string' ? input.title.trim() : '';
        const process = {
          key: itemKey(item, itemIndex, 'tool'),
          id: item.toolUseId || item.id,
          type: 'tool',
          name: item.toolName,
          title: toolDisplayTitle(item.toolName),
          input: formatSidePanelValue(item.input),
          ...(inputTitle ? { inputTitle } : {}),
          output: formatSidePanelValue(item.output),
          isError: item.isError === true,
          status: item.status,
          ...(typeof item.progressText === 'string' ? { progressText: item.progressText } : {}),
          ...(item.display ? { display: item.display } : {}),
          ...(rawMessage ? { rawMessage } : {}),
        };
        const questionResult = isChromeQuestionTool(item) && questionPresentation(item, input);
        if (questionResult) {
          flushProcesses();
          entries.push({
            role: 'question-presentation',
            key: process.key,
            item: { ...process, questionResult },
          });
        } else {
          addProcess(process, itemIndex);
        }
        if (item.attachments?.length || rawMessage?.delivery?.mediaUrls?.length) {
          flushProcesses();
          entries.push({
            role: 'assistant',
            key: itemKey(item, itemIndex, 'tool-media'),
            text: '',
            rawMessage,
            display: { ...item.display, keepVisible: true },
          });
        }
      }
    }
    flushProcesses();
  }
  return foldChromeExtensionEntries(entries, { protectTrailingTurn });
}
