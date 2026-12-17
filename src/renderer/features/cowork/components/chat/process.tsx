import { createContext, Fragment, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDownIcon, ChevronRightIcon, ClockIcon } from '@heroicons/react/24/outline';
import { SparklesIcon } from '@heroicons/react/24/solid';

import { Phase, type AnswerItem, type MessagePhase, type QuestionBatch } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { CopyButton, ThinkingMarkdown } from './markdown';
import { AssistantMarkdown } from './message-webpages';
import { InlineToolPreview, ToolText } from './tool-preview';
import { readableToolArguments, readableToolResult, toolArguments } from './tool-reader-data';

type Row = Snapshot['messages'][number];

// Search temporarily reveals even nested disclosures. Keep each manual choice
// intact until the user explicitly toggles the conversation-wide control.
export const ProcessMode = createContext<{ expanded: boolean; searching: boolean; following: boolean; follow?: RefObject<boolean> }>({
  expanded: false, searching: false, following: true,
});

function usePhaseLabels() {
  const zh = useLanguage() === 'zh';
  const labels: Record<MessagePhase, string> = {
    [Phase.Preparing]: zh ? '正在生成参数' : 'Preparing arguments',
    [Phase.Running]: zh ? '执行中' : 'Running',
    [Phase.Waiting]: zh ? '等待回答' : 'Waiting for an answer',
    [Phase.Completed]: zh ? '已完成' : 'Completed',
    [Phase.Failed]: zh ? '执行失败' : 'Failed',
    [Phase.Cancelled]: zh ? '已取消' : 'Cancelled',
    [Phase.Interrupted]: zh ? '已中断' : 'Interrupted',
    [Phase.Unknown]: zh ? '结果未知' : 'Outcome unknown',
  };
  return { zh, labels };
}

function pending(phase?: MessagePhase) {
  return phase === Phase.Preparing || phase === Phase.Running || phase === Phase.Waiting;
}

function toolPhase(row: Row, active: boolean) {
  if (!active && pending(row.phase)) return Phase.Unknown;
  return row.phase ?? (row.isError ? Phase.Failed : Phase.Unknown);
}

function Disclosure({ className, summary, children, toolIdentity, groupId, accordion, lastTool }: {
  className: string;
  summary: ReactNode | ((open: boolean) => ReactNode);
  children: ReactNode;
  toolIdentity?: string;
  groupId?: string;
  accordion?: string;
  lastTool?: string;
}) {
  const { expanded, searching } = useContext(ProcessMode);
  const [state, setState] = useState<'closed' | 'closing' | 'open'>(expanded ? 'open' : 'closed');
  const open = searching || state === 'open';
  useLayoutEffect(() => setState(expanded ? 'open' : 'closed'), [expanded]);
  useEffect(() => {
    if (state !== 'closing') return;
    // Keep the measured body until the 200ms native size transition finishes.
    const timer = window.setTimeout(() => setState('closed'), 220);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <details className={className} data-tool-identity={toolIdentity} name={expanded || searching ? undefined : accordion} open={open}
      onToggle={event => {
        if (!searching && open && !event.currentTarget.open) setState('closing');
      }}>
      <summary className={toolIdentity ? 'process-summary__tool-title' : undefined} aria-expanded={open} data-process-summary-key={groupId}
        data-process-summary-last-tool={lastTool}
        aria-disabled={searching}
        onClick={event => { event.preventDefault(); if (!searching) setState(open ? 'closing' : 'open'); }}>
        {typeof summary === 'function' ? summary(open) : summary}
        {!toolIdentity && <ChevronRightIcon className="chat-chevron" width={13} />}
      </summary>
      {(searching || state !== 'closed') &&
        <div className={toolIdentity ? 'process-disclosure-content process-summary__tool-detail' : 'process-disclosure-content'}>
          {children}
        </div>}
    </details>
  );
}

function Thinking({ row, live }: { row: Row; live: boolean }) {
  const { zh, labels } = usePhaseLabels();
  const mode = useContext(ProcessMode);
  const [show, setShow] = useState(mode.expanded);
  const [overflow, setOverflow] = useState(false);
  const [tail, setTail] = useState(false);
  const expanded = mode.searching || show;
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(expanded);
  const hasStreamed = useRef(false);
  useLayoutEffect(() => setShow(mode.expanded), [mode.expanded]);
  useLayoutEffect(() => {
    const viewport = body.current!;
    const prose = content.current!;
    function measure() {
      const lineHeight = Number.parseFloat(getComputedStyle(viewport).lineHeight);
      setOverflow(prose.offsetHeight > Math.round(lineHeight * 10));
      if (!expanded && live && mode.follow?.current !== false) viewport.scrollTop = viewport.scrollHeight;
      setTail(!expanded && viewport.scrollTop > 0);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(prose);
    measure();
    return () => observer.disconnect();
  }, [expanded, live, mode.follow]);
  useLayoutEffect(() => {
    const viewport = body.current!;
    if (live) hasStreamed.current = true;
    if (expanded) viewport.scrollTop = 0;
    else if ((live && mode.follow?.current !== false) || (wasExpanded.current && hasStreamed.current)) {
      viewport.scrollTop = viewport.scrollHeight;
    }
    wasExpanded.current = expanded;
    setTail(!expanded && viewport.scrollTop > 0);
  }, [row.text, live, expanded, mode.following, mode.follow]);
  return (
    <div className={live ? 'chat-group--streaming-thinking' : 'process-thinking'} data-message-id={row.id}>
      <div className="chat-thinking-heading">
        <div className="chat-thinking-title">
          {live ? <span className="chat-pulse" /> : <SparklesIcon width={12} />}Thinking
          {row.phase === Phase.Interrupted && <small>{labels[row.phase]}</small>}
        </div>
        <CopyButton text={row.text} />
      </div>
      <div className="chat-thinking-card">
        <div data-thinking-body="" data-expanded={expanded} data-tail={tail} id={id} ref={body}>
          <div ref={content}><ThinkingMarkdown text={row.text} streaming={live} /></div>
        </div>
        {overflow && <button type="button" className="chat-thinking-toggle" aria-expanded={expanded} aria-controls={id}
          disabled={mode.searching}
          title={expanded ? (zh ? '收起思考' : 'Collapse thinking') : (zh ? '展开思考' : 'Expand thinking')}
          aria-label={expanded ? (zh ? '收起思考' : 'Collapse thinking') : (zh ? '展开思考' : 'Expand thinking')}
          onClick={() => setShow(!show)}>
          <ChevronDownIcon width={15} />
        </button>}
      </div>
    </div>
  );
}

// Pair only unambiguous IDs from this completed call. An incomplete or
// malformed result remains a normal tool card with the original payloads.
function questionReceipt(args: string, text: string) {
  try {
    const { questions }: QuestionBatch = JSON.parse(args);
    const { answers }: { answers: AnswerItem[] } = JSON.parse(text);
    if (!Array.isArray(questions) || !Array.isArray(answers) || !questions.length || questions.length !== answers.length) return;
    const byId = new Map(answers.map(item => [item.id, item]));
    const result = [];
    for (const { id, question } of questions) {
      const item = byId.get(id);
      if (typeof id !== 'string' || !id || typeof question !== 'string' || !item ||
          !Array.isArray(item.selected) || !item.selected.every(value => typeof value === 'string') ||
          (item.custom !== undefined && typeof item.custom !== 'string')) return;
      byId.delete(id);
      result.push({ id, question, answer: [...item.selected, item.custom].filter(Boolean).join('\n') });
    }
    return result;
  } catch {
    return;
  }
}

function compact(text: string) {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length <= 160 ? line : line.slice(0, 159) + '…';
}

function toolInput(name: string, args: ReturnType<typeof toolArguments>) {
  if (!args) return;
  const { file_path, path, pattern, description } = args;
  const fields = name === 'pwsh' || name === 'bash' ? [description] : [file_path, path, pattern];
  const target = fields.filter(value => typeof value === 'string' && value.trim()).join(' · ');
  if (target) return compact(target);
}

function ToolDetails({ row, phase, status, fields }: {
  row: Row; phase: MessagePhase; status: string; fields: ReturnType<typeof toolArguments>;
}) {
  const { zh, labels } = usePhaseLabels();
  const { searching } = useContext(ProcessMode);
  const details = row.argumentDetails;
  const formattedDetails = useMemo(() => readableToolArguments(details, toolArguments(details)), [details]);
  const args = formattedDetails ?? readableToolArguments(row.args, fields, row.toolPreview);
  const result = readableToolResult(row.text, row.toolName, fields, phase === Phase.Completed && !row.isError);
  const waitingResult = zh ? '正在等待结果' : 'Waiting for result';
  return <>
    <div className="process-summary__tool-args">
      <div className="process-summary__detail-label">{zh ? '工具参数' : 'Tool Input'}</div>
      <ToolText text={args ?? ''} copiedText={details ?? (row.toolPreview ? args : row.args)} language="json" compact searching={searching}
        empty={phase === Phase.Preparing ? labels[phase] : (zh ? '暂无可显示的参数' : 'No displayable parameters')} />
    </div>
    <div className="process-summary__tool-result" data-tool-error={row.isError || undefined}>
      <div className="process-summary__detail-label">{zh ? '执行结果' : 'Result'}</div>
      <ToolText text={result.text} copiedText={row.text} language={result.language} terminal={result.terminal} compact searching={searching}
        empty={pending(phase) ? waitingResult : phase === Phase.Completed ? undefined : status} />
    </div>
  </>;
}

function Tool({ row, active, turnId }: { row: Row; active: boolean; turnId: string }) {
  const { zh, labels } = usePhaseLabels();
  const { searching } = useContext(ProcessMode);
  const phase = toolPhase(row, active);
  const live = pending(phase);
  const style = live ? Phase.Running : phase;
  const fields = useMemo(() => toolArguments(row.args), [row.args]);
  const receipt = phase === Phase.Completed && row.toolName === 'ask_user_question' && row.args
    ? questionReceipt(row.args, row.text) : undefined;
  const name = row.toolName || 'Tool';
  const status = phase === Phase.Waiting && name !== 'ask_user_question' ? (zh ? '等待批准' : 'Awaiting approval') : labels[phase];
  const preview = receipt ? compact(receipt.map(item => item.question).join(' · ')) : toolInput(name, fields);
  const input = phase === Phase.Preparing && row.argumentChars != null
    ? status + ' · ' + row.argumentChars + (zh ? ' 字符' : ' characters')
    : phase === Phase.Waiting && preview ? status + ' · ' + preview : preview ?? (phase === Phase.Completed ? '' : status);
  const summary = <>
    <span role="img" title={status} aria-label={status}
      className={'process-summary__tool-status process-summary__tool-status--' + style} />
    <strong title={name}>{name}</strong>
    <span className="process-summary__tool-input" title={input}>{input}</span>
  </>;
  const inline = live || phase === Phase.Completed ? row.toolPreview : undefined;
  const toolIdentity = JSON.stringify([turnId, row.id]);
  return (
    <div className={(live ? 'process-live--tool' : 'process-tool') + (inline || receipt ? ' process-tool-preview-layout' : '')}
      data-message-id={row.id} data-question-receipt={receipt ? '' : undefined}>
      <Disclosure className="chat-tool process-summary__tool" toolIdentity={toolIdentity} summary={summary}>
        <ToolDetails row={row} phase={phase} status={status} fields={fields} />
      </Disclosure>
      {inline && <div className="process-tool-preview" data-preview-kind={inline.kind}>
        <InlineToolPreview preview={inline} result={phase === Phase.Completed ? row.text : undefined}
          searching={searching} toolIdentity={toolIdentity} />
      </div>}
      {receipt && <dl className="chat-question-receipt">
        {receipt.map(({ id, question, answer }) => <div key={id}>
          <dt>{question}</dt>
          <dd>{answer || <em>{zh ? '已跳过' : 'Skipped'}</em>}</dd>
        </div>)}
      </dl>}
    </div>
  );
}

function Answer({ row, active }: { row: Row; active: boolean }) {
  const { labels } = usePhaseLabels();
  const streaming = active && row.phase === Phase.Running;
  return (
    <div data-message-id={row.id} className={streaming ? 'chat-group--streaming' : 'chat-answer'}>
      <div className="chat-bubble__text chat-message-bubble">
        <AssistantMarkdown text={row.text} messageId={row.id} streaming={streaming} />
        {!!row.text && <CopyButton text={row.text} floating />}
      </div>
      {row.phase === Phase.Interrupted && <small>{labels[row.phase]}</small>}
    </div>
  );
}

// Each assistant segment is a boundary. Never combine later thoughts or
// tool calls with an earlier segment, even when they share a model step.
function Sequence({ rows, active, turnId }: { rows: Row[]; active: boolean; turnId: string }) {
  const parts: ReactNode[] = [];
  for (let i = 0; i < rows.length;) {
    const row = rows[i];
    if (row.role === 'assistant') {
      parts.push(<Answer row={row} key={row.id} active={active} />);
      i++;
      continue;
    }
    const start = i++;
    while (i < rows.length && rows[i].role !== 'assistant') i++;
    const group = rows.slice(start, i);
    const tools = group.filter(item => item.role === 'tool');
    const thoughts = group.length - tools.length;
    const lastTool = tools.at(-1);
    const showLive = active && (i === rows.length || group.some(item => pending(item.phase)));
    const children = group.map(item => item.role === 'thinking'
      ? <Thinking key={item.id} row={item} live={active && item.phase === Phase.Running} />
      : <Tool key={item.id} row={item} active={active} turnId={turnId} />);
    if (showLive) {
      parts.push(...children);
    } else {
      parts.push(
        <Disclosure key={row.id} className="process-summary-group" groupId={row.id} accordion={turnId}
          lastTool={lastTool && JSON.stringify([turnId, lastTool.id])} summary={<>
            {thoughts > 0 && <span>Thinking {thoughts}</span>}
            {tools.length > 0 && <span>Tool {tools.length}</span>}
          </>}>
          {children}
        </Disclosure>,
      );
    }
  }
  return parts;
}

// Comments preceding the last tool belong to the process. Later assistant
// segments form one answer, even if reasoning resumes between paragraphs.
export function answerStart(rows: Row[]) {
  const tool = rows.findLastIndex(row => row.role === 'tool');
  const start = rows.findIndex((row, index) => index > tool && row.role === 'assistant');
  return start < 0 ? rows.length : start;
}

export function Timeline({ rows, active, turnId, start, apps }: {
  rows: Row[]; active: boolean; turnId: string; start: number; apps?: ReadonlyMap<string, ReactNode>;
}) {
  const zh = useLanguage() === 'zh';
  const content: ReactNode[] = [];
  function process(from: number, to: number, key: string) {
    if (from >= to) return;
    const steps = <Sequence rows={rows.slice(from, to)} active={active} turnId={turnId} />;
    content.push(active ? <Fragment key={key}>{steps}</Fragment> :
      <Disclosure key={key} className="completed-process" summary={open => <>
        <ClockIcon width={22} />
        {open ? (zh ? '收起处理过程' : 'Hide process') : (zh ? '展开处理过程' : 'Show process')}
      </>}>{steps}</Disclosure>);
  }
  let from = 0;
  if (apps?.size) for (const [index, row] of rows.entries()) {
    if (!apps.has(row.id)) continue;
    process(from, index + 1, 'process:' + row.id);
    content.push(<Fragment key={'app:' + row.id}>{apps.get(row.id)}</Fragment>);
    from = index + 1;
  }
  const answer = active ? from : Math.max(from, start);
  process(from, answer, 'process-end');
  content.push(<Sequence key="response" rows={rows.slice(answer)} active={active} turnId={turnId} />);
  return content;
}
