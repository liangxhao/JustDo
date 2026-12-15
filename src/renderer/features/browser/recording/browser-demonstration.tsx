import { CameraIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { demoLimit, type BrowserExchange, type BrowserRecording, type BrowserStep, type DemonstrationAction } from '@shared/browser/browser.js';
import type { SelectedAttachment } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';

export const demonstrationCopy = {
  zh: {
    title: '网页演示', start: '开始录制', stop: '停止录制', clear: '清空', add: '添加到输入框', close: '关闭', remove: '移除',
    guide: '记录前台网页导航、按钮与链接点击、滚动。选中文字后右键可加笔记。切换标签后跟随当前网页。',
    page: '访问', click: '点击', scroll: '滚动', note: '笔记', up: '向上', down: '向下',
    failed: '操作未完成，请检查当前网页和附件剩余名额。', picture: '关键截图', capture: '记录画面',
    pictures: '允许手动截取当前可见网页。画面可能包含个人信息，请先检查。每次最多保留 4 张。',
    network: '记录本页同源 XHR / fetch 的方法、状态和耗时，最多 80 条。请求地址和内容不记录。',
    denied: '截图失败。请检查网页是否已加载，或有输入框、内嵌网页等内容。',
    include: '我已检查截图，作为图片附件添加', includeRequests: '添加下列网络摘要', requests: '请求', step: '步骤',
    scope: '页面', error: '未完成', review: '检查并移除敏感信息。截图和网络摘要需要另行勾选。录制会追加到已有内容。',
  },
  en: {
    title: 'Browser demonstration', start: 'Start recording', stop: 'Stop recording', clear: 'Clear', add: 'Add to prompt',
    close: 'Close', remove: 'Remove', guide: 'Record navigation, clicks and scrolling on the foreground tab. Right-click selected text to add a note. Recording follows the active tab.',
    page: 'Navigate', click: 'Click', scroll: 'Scroll', note: 'Note', up: 'Up', down: 'Down',
    failed: 'Action failed. Check the active page and available attachment slots.', picture: 'Screenshot', capture: 'Capture',
    pictures: 'Allow manual screenshots of the visible page, up to four. Check the page for personal information first.',
    network: 'Record the method, status and duration of up to 80 same-origin XHR / fetch requests. Request URLs and contents are excluded.',
    denied: 'Capture failed. Check for page loading, form fields or embedded frames.',
    include: 'I reviewed the screenshots. Attach them as images.', includeRequests: 'Add the request summaries below',
    requests: 'Requests', step: 'Step', scope: 'Page', error: 'Incomplete',
    review: 'Remove sensitive content before adding. Images and requests need separate selection. New recordings append here.',
  },
};

interface Props {
  data: BrowserRecording;
  act(action: DemonstrationAction): Promise<boolean>;
}
export type DemoDraft = (value: string, images?: SelectedAttachment[]) => void;

export function Capture({ data, act }: Props) {
  const t = demonstrationCopy[useLanguage()];
  const [busy, lock] = useState(false);
  const [failed, report] = useState(false);
  const count = data.steps.filter(row => row.kind === 'picture').length;
  return <div id="browser-recording">
    <span>{t.step} {data.steps.length}/{demoLimit.steps}</span>
    {data.network && <span>{t.requests} {data.requests.length}/{demoLimit.requests}</span>}
    {data.pictures && <button id="browser-capture" disabled={data.paused || busy || count >= demoLimit.pictures || data.steps.length >= demoLimit.steps}
      onClick={async () => {
        lock(true);
        report(!await act('capture'));
        lock(false);
      }}><CameraIcon /> {t.capture} {count}/{demoLimit.pictures}</button>}
    {failed && <span role="alert">{t.denied}</span>}
  </div>;
}

export function Demonstration({ id, sessionId, data, act, onDraft, close }: Props & {
  id: string; sessionId: string; onDraft: DemoDraft; close(): void;
}) {
  const { steps, requests } = data;
  const t = demonstrationCopy[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, report] = useState(false);
  const [adding, lock] = useState(false);
  const [pending, waitRemoval] = useState<number>();
  // A successful IPC receipt can precede React committing the updated review.
  const busy = adding || (pending !== undefined && (steps.some(row => row.id === pending) ||
    requests.some(row => row.id === pending)));
  const [network, observe] = useState(false);
  const [pictures, allow] = useState(false);
  const [attach, include] = useState(false);
  const [summary, summarize] = useState(false);
  const [previews, show] = useState<Record<number, string | undefined>>({});
  const shots = steps.filter(row => row.kind === 'picture');
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let stale = false;
    const read = async ({ id: step }: BrowserStep) =>
      [step, await window.harness.browser.picture(id, step).catch(() => undefined)] as const;
    void Promise.all(steps.filter(row => row.kind === 'picture').map(read)).then(rows => {
      if (!stale) show(Object.fromEntries(rows));
    });
    return () => { stale = true; };
  }, [id, steps]);
  const describe = ({ kind, text, address, id }: BrowserStep) => {
    const value = kind === 'picture' ? 'browser-' + id + '.jpg' :
      kind === 'scroll' && (text === 'up' || text === 'down') ? t[text] : text;
    return t[kind] + ' · ' + value + ' (' + address + ')';
  };
  const describeRequest = (row: BrowserExchange, list: BrowserStep[]) => {
    const index = list.findIndex(step => step.id === row.step);
    return [t.scope + ' ' + row.site, ...(index >= 0 ? [t.step + ' ' + (index + 1)] : []),
      row.method, row.status || t.error, row.milliseconds + ' ms'].join(' · ');
  };
  const chosen = steps.filter(row => row.kind !== 'picture' || attach);
  const reviewed = shots.every(row => previews[row.id]);
  async function add() {
    lock(true);
    const images = attach && shots.length
      ? await window.harness.browser.pictures(id, sessionId, shots.map(row => row.id)).catch(() => undefined) : [];
    lock(false);
    if (!images) { report(true); return; }
    if (!dialog.current?.open) {
      for (const image of images) void window.harness.detach(image.token);
      return;
    }
    const lines = chosen.map((step, index) => (index + 1) + '. ' + describe(step));
    if (summary && requests.length) lines.push(t.requests, ...requests.map(row => describeRequest(row, chosen)));
    onDraft([t.title, ...lines].join('\n'), images);
    dialog.current.close();
  }
  async function discard(id?: number) {
    include(false);
    summarize(false);
    waitRemoval(id ?? steps[0]?.id ?? requests[0]?.id);
    const ok = await act(id === undefined ? 'clear' : { type: 'remove', id });
    if (!ok) waitRemoval(undefined);
    report(!ok);
  }
  function remove(row: { id: number }) {
    return <button type="button" aria-label={t.remove} title={t.remove} disabled={busy} data-remove-evidence={row.id}
      onClick={() => void discard(row.id)}><TrashIcon /></button>;
  }
  return <dialog id="browser-demonstration" ref={dialog} aria-label={t.title} onClose={close}>
    <header><h2>{t.title}</h2><button aria-label={t.close} onClick={() => dialog.current?.close()}><XMarkIcon /></button></header>
    <p>{t.guide}</p>
    <label><input type="checkbox" id="browser-allow-pictures" checked={pictures} onChange={e => allow(e.target.checked)} />{t.pictures}</label>
    <label><input type="checkbox" id="browser-allow-network" checked={network} onChange={e => observe(e.target.checked)} />{t.network}</label>
    {(steps.length > 0 || requests.length > 0) && <>
      <p>{t.review}</p>
      <section className="demo-review">
        <ol>{steps.map(step => <li key={step.id} data-step={step.kind}>{remove(step)}{describe(step)}
          {step.kind === 'picture' && previews[step.id] && <img src={previews[step.id]} alt={t.picture} />}
        </li>)}</ol>
        {requests.length > 0 && <><strong>{t.requests} · {requests.length}</strong>
          <ol>{requests.map(row => <li key={row.id} data-request={row.id}>{remove(row)}{describeRequest(row, steps)}</li>)}</ol></>}
      </section>
      {!!shots.length && <label><input id="browser-include-pictures" type="checkbox" disabled={!reviewed || busy || !sessionId}
        checked={attach} onChange={e => include(e.target.checked)} />{t.include}</label>}
      {!!requests.length && <label><input id="browser-include-requests" type="checkbox" disabled={busy}
        checked={summary} onChange={e => summarize(e.target.checked)} />{t.includeRequests}</label>}
    </>}
    <footer>
      <button className="primary-action" id="browser-start-demonstration" disabled={busy}
        onClick={() => void act({ type: 'start', pictures, network }).then(ok => {
          if (ok) dialog.current?.close();
          else report(true);
        })}>{t.start}</button>
      <button id="browser-clear-demo" disabled={busy || (!steps.length && !requests.length)}
        onClick={() => void discard()}>{t.clear}</button>
      <button id="browser-add-demo" disabled={busy || (attach && !reviewed) || (!chosen.length && !(summary && requests.length))}
        onClick={() => void add()}>{t.add}</button>
    </footer>
    {failed && <p role="alert">{t.failed}</p>}
  </dialog>;
}
