import { computerAction } from '../computer-action';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRightIcon, ClockIcon } from '@heroicons/react/24/outline';
import { SparklesIcon } from '@heroicons/react/24/solid';

import { Phase, type AnswerItem, type MessagePhase, type QuestionBatch } from '../../protocol.js';
import { useLanguage } from '../i18n';
import { CopyButton, Markdown } from './markdown';
import { FileScope, toolFile } from './file-links';

type Row = Snapshot['messages'][number];

// Search temporarily reveals even nested disclosures. Keep each manual choice
// intact until the user explicitly toggles the conversation-wide control.
export const ProcessMode = createContext({ expanded: false, searching: false });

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

function Disclosure({ className, summary, children, identity, groupId, accordion, lastTool, keepMounted }: {
  className: string;
  summary: ReactNode | ((open: boolean) => ReactNode);
  children: ReactNode;
  identity?: string;
  groupId?: string;
  accordion?: string;
  lastTool?: string;
  keepMounted?: boolean;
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
    <details className={className} data-tool-identity={identity} name={expanded || searching ? undefined : accordion} open={open}
      onToggle={event => {
        if (!searching && open && !event.currentTarget.open) setState('closing');
      }}>
      <summary aria-expanded={open} data-process-summary-key={groupId}
        data-process-summary-last-tool={lastTool}
        aria-disabled={searching}
        onClick={event => { event.preventDefault(); if (!searching) setState(open ? 'closing' : 'open'); }}>
        {typeof summary === 'function' ? summary(open) : summary}
        <ChevronRightIcon className="chat-chevron" width={13} />
      </summary>
      {(keepMounted || searching || state !== 'closed') && <div className="process-disclosure-content">{children}</div>}
    </details>
  );
}

function Thinking({ row, live }: { row: Row; live: boolean }) {
  const { zh, labels } = usePhaseLabels();
  const mode = useContext(ProcessMode);
  const [show, setShow] = useState(false);
  const expanded = mode.searching || show;
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (live && !expanded && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [row.text, live, expanded]);
  return (
    <div className={live ? 'chat-group--streaming-thinking' : 'process-thinking'} data-message-id={row.id}>
      <div className="chat-thinking-heading">
        {live ? (
          <button type="button" className="chat-thinking-title" aria-expanded={expanded} disabled={mode.searching}
            title={expanded ? (zh ? '收起思考' : 'Collapse thinking') : (zh ? '展开思考' : 'Expand thinking')}
            onClick={() => setShow(!show)}>
            <span className="chat-pulse" />Thinking<ChevronRightIcon width={13} className="chat-chevron" />
          </button>
        ) : (
          <div className="chat-thinking-title">
            <SparklesIcon width={12} />Thinking
            {row.phase === Phase.Interrupted && <small>{labels[row.phase]}</small>}
          </div>
        )}
        <CopyButton text={row.text} />
      </div>
      <div data-thinking-body="" ref={body} className={live && !expanded ? 'chat-thinking-tail' : undefined}>{row.text}</div>
    </div>
  );
}

function ToolContent({ text, title, className }: { text: string; title: string; className: string }) {
  let content = text;
  try {
    content = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Results may be plain text.
  }
  return (
    <div className={className}>
      <div className="chat-code__header"><span>{title}</span><CopyButton text={text} /></div>
      <pre className="chat-pre--wrap">{content}</pre>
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

function Tool({ row, active, turnId }: { row: Row; active: boolean; turnId: string }) {
  const path = toolFile(useContext(FileScope), row);
  const { zh, labels } = usePhaseLabels();
  const phase = toolPhase(row, active);
  const live = pending(phase);
  const style = live ? 'running' : phase === Phase.Interrupted ? 'cancelled' : phase;
  const receipt = phase === Phase.Completed && row.toolName === 'ask_user_question' && row.args
    ? questionReceipt(row.args, row.text) : undefined;
  const operation = row.toolName === 'computer' && computerAction(row.args, zh);
  const name = operation || (row.toolName === 'ask_user_question' ? (zh ? '交互问答' : 'Question') :
    row.toolName?.replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase()) || 'Tool');
  const input = phase === Phase.Preparing && row.argumentChars != null
    ? labels[phase] + ' · ' + row.argumentChars + (zh ? ' 字符' : ' characters')
    : phase === Phase.Waiting && row.toolName !== 'ask_user_question' ? (zh ? '等待批准' : 'Awaiting approval')
    : receipt ? receipt.map(item => item.question).join(' · ')
    : phase === Phase.Completed ? row.args : labels[phase];
  const summary = <>
    <span title={labels[phase]} aria-label={labels[phase]}
      className={'process-summary__tool-status process-summary__tool-status--' + style} />
    <strong>{name}</strong>
    <span className="process-summary__tool-input">{input}</span>
  </>;
  const raw = <>
    {path && <button type="button" data-file-path={path}>{zh ? '打开文件' : 'Open file'} · {path}</button>}
    {row.args && <ToolContent className="process-summary__tool-args"
      text={row.args} title={zh ? '工具参数' : 'Arguments'} />}
    {row.text && <ToolContent className="process-summary__tool-result"
      text={row.text} title={zh ? '执行结果' : 'Result'} />}
  </>;
  return (
    <div className={live ? 'process-live--tool' : 'process-tool'} data-message-id={row.id}>
      {!row.args && !row.text ? <div className="chat-tool-line">{summary}</div> : (
        <Disclosure className="chat-tool" identity={JSON.stringify([turnId, row.id])} summary={summary}>
          {receipt ? <>
            <dl className="chat-question-receipt">
              {receipt.map(({ id, question, answer }) => <div key={id}>
                <dt>{question}</dt>
                <dd>{answer || <em>{zh ? '已跳过' : 'Skipped'}</em>}</dd>
              </div>)}
            </dl>
            <Disclosure className="chat-question-source" keepMounted summary={zh ? '查看工具记录' : 'Tool record'}>
              {raw}
            </Disclosure>
          </> : raw}
        </Disclosure>
      )}
    </div>
  );
}

function Answer({ row, active }: { row: Row; active: boolean }) {
  const { labels } = usePhaseLabels();
  const streaming = active && row.phase === Phase.Running;
  return (
    <div data-message-id={row.id} className={streaming ? 'chat-group--streaming' : 'chat-answer'}>
      <div className="chat-bubble__text"><Markdown text={row.text} streaming={streaming} /></div>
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

export function Timeline({ rows, active, turnId, start }: {
  rows: Row[]; active: boolean; turnId: string; start: number;
}) {
  const zh = useLanguage() === 'zh';
  if (active || !start) {
    return <Sequence rows={rows} active={active} turnId={turnId} />;
  }
  return (
    <>
      <Disclosure className="completed-process" summary={open => <>
        <ClockIcon width={22} />
        {open ? (zh ? '收起处理过程' : 'Hide process') : (zh ? '展开处理过程' : 'Show process')}
      </>}>
        <Sequence rows={rows.slice(0, start)} active={false} turnId={turnId} />
      </Disclosure>
      <Sequence rows={rows.slice(start)} active={false} turnId={turnId} />
    </>
  );
}
