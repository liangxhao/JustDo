import {
  ArrowRightIcon, ArrowTopRightOnSquareIcon, ArrowsUpDownIcon, Bars3BottomLeftIcon, ChatBubbleLeftEllipsisIcon, CheckIcon,
  ChevronDownIcon, CodeBracketIcon, CursorArrowRaysIcon, DocumentTextIcon, GlobeAltIcon, KeyIcon,
  PhotoIcon, ShieldCheckIcon, TrashIcon, VideoCameraIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import type { BrowserExchange, BrowserRecording, BrowserStep, RecordingOpenedRevision, RecordingReviewAction, RecordingReviewExport } from '@shared/browser/browser.js';
import type { RecordingBody, RecordingBodyDirection } from '@shared/browser/recording-network.js';
import { RecordingAction, type BrowserRecordingTarget } from '@shared/browser/browser-recording-guest.js';
import { MAX_ATTACHMENTS, type SelectedAttachment } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import type { DemoDraft } from './browser-demonstration';
import './browser-recording-review.css';

const labels = {
  zh: {
    review: '操作演示', subtitle: '整理操作步骤，交给助手参考', historySubtitle: '已发送的录制版本',
    externalSubtitle: '其他目录中的录制版本，只读查看',
    title: '演示标题', titlePlaceholder: '为这段操作起个名字',
    note: '演示说明', notePlaceholder: '希望助手学会什么？（选填）', stepNote: '步骤说明', stepNotePlaceholder: '补充这一步的意图或注意事项…',
    close: '关闭预览', discard: '丢弃演示', remove: '移除', add: '添加到会话', privacy: '隐私检查',
    privacyHelp: '添加前检查步骤、截图和网络明细。截图和网络明细需要单独勾选。',
    steps: '操作步骤', edit: '可以编辑', page: '访问页面', click: '点击', scroll: '滚动', picture: '关键截图',
    selection: '笔记', up: '向上', down: '向下', pageDetails: '页面信息', address: '网址',
    doubleClick: '双击', input: '输入', select: '选择', key: '按键', contextMenu: '右键', drag: '拖放',
    hover: '悬停', navigate: '访问页面', openTab: '打开标签页', switchTab: '切换标签页', closeTab: '关闭标签页',
    gap: '恢复录制', observe: '页面变化', pageTitle: '页面标题', element: '元素详情', role: '角色',
    elementName: '名称', selector: '选择器', frame: '框架地址', html: 'HTML', tag: '标签',
    locators: '定位方式', destination: '目标元素', viewport: '页面', scrollRegion: '滚动区域',
    inputValue: '输入值', value: '操作值', protectedField: '敏感字段值已隐藏', imageUnavailable: '这一步的截图不可用',
    attributes: '属性', bounds: '位置和大小', observed: '操作后观察到', pointer: '点击位置', state: '状态',
    editedValue: '已调整输入值，原有截图和请求已解除关联。',
    requests: '网络请求', requestSite: '页面', step: '步骤', incomplete: '未完成',
    api: '接口', document: '文档', crossOrigin: '跨源请求', complete: '已完成', failedRequest: '失败', cancelled: '已取消',
    redirected: '已重定向', dns: '域名解析', tls: '安全连接', timeout: '超时', blocked: '已拦截', connection: '连接中断', other: '网络错误',
    includePictures: '我已检查截图，作为图片附件添加', includeRequests: '添加所选网络请求明细', useRequest: '包含请求',
    usePicture: '包含截图', choosePictures: (count: number) => `已选 ${count} 张截图，最多 ${MAX_ATTACHMENTS} 张。请在步骤中选择。`,
    moreRequests: '查看更多请求',
    requestBody: '请求正文', responseBody: '响应正文', readingBody: '正在读取正文…', empty: '还没有记录任何操作。',
    bodyStates: {
      empty: '没有正文。', unavailable: '正文不可用。', protected: '已隐藏敏感或跨源正文。',
      unsupported: '此正文格式超出采集范围。', 'too-large': '正文超出采集容量。',
    },
    saveToWorkspace: '在工作目录保存录制详情', openRecording: '查看录制', recordingCount: '条操作记录',
    saveRevision: '保存新版本', revisionSaved: '已保存版本', discardEdits: '放弃编辑',
    exportDev: '导出 JustDo 格式', exportedDev: '已导出 JustDo 录制',
    detailsUnavailable: '网络详情文件不可用，已保留操作步骤。',
    detailsNeedWorkspace: '需要可写工作目录才能随消息添加网络详情文件。',
    exportFailed: '录制详情保存失败。请确认工作目录可写后重试。',
    lengthExceeded: '演示文字超过 64,000 字符。请减少将加入输入框的内容。',
    sendHint: '添加后可在输入框继续编辑', failed: '操作未完成，请重试。',
    imageFailed: '未能添加截图。请检查会话和附件剩余名额。',
  },
  en: {
    review: 'Browser demonstration', subtitle: 'Refine the steps for your assistant', historySubtitle: 'Recording sent with this message',
    externalSubtitle: 'Read-only recording from another folder',
    title: 'Demonstration title',
    titlePlaceholder: 'Name this demonstration', note: 'Demonstration notes', notePlaceholder: 'What should the assistant learn? (optional)',
    stepNote: 'Step notes', stepNotePlaceholder: 'Add intent or a helpful note…', close: 'Close preview', discard: 'Discard demonstration',
    remove: 'Remove', add: 'Add to conversation', privacy: 'Privacy review',
    privacyHelp: 'Review steps, screenshots and request details before adding. Select screenshots and request details separately.',
    steps: 'Recorded steps', edit: 'Editable', page: 'Navigate', click: 'Click', scroll: 'Scroll', picture: 'Screenshot',
    selection: 'Note', up: 'Scroll up', down: 'Scroll down', pageDetails: 'Page details', address: 'Address',
    doubleClick: 'Double-click', input: 'Type', select: 'Select', key: 'Press key', contextMenu: 'Right-click', drag: 'Drag and drop',
    hover: 'Hover', navigate: 'Navigate', openTab: 'Open tab', switchTab: 'Switch tab', closeTab: 'Close tab',
    gap: 'Resume recording', observe: 'Page change', pageTitle: 'Page title', element: 'Element details', role: 'Role',
    elementName: 'Name', selector: 'Selector', frame: 'Frame address', html: 'HTML', tag: 'Tag',
    locators: 'Locators', destination: 'Destination element', viewport: 'Page', scrollRegion: 'Scroll region',
    inputValue: 'Input value', value: 'Action value', protectedField: 'Sensitive field value hidden', imageUnavailable: 'Screenshot unavailable for this step',
    attributes: 'Attributes', bounds: 'Position and size', observed: 'Observed after this action', pointer: 'Pointer position', state: 'State',
    editedValue: 'The input changed. The original screenshots and requests are detached from this step.',
    requests: 'Network requests', requestSite: 'Page', step: 'Step', incomplete: 'Incomplete',
    api: 'API', document: 'Document', crossOrigin: 'Cross-origin', complete: 'Complete', failedRequest: 'Failed', cancelled: 'Cancelled',
    redirected: 'Redirected', dns: 'DNS', tls: 'Secure connection', timeout: 'Timed out', blocked: 'Blocked', connection: 'Connection lost', other: 'Network error',
    includePictures: 'I reviewed the screenshots. Attach them as images.', includeRequests: 'Add selected request details', useRequest: 'Include request',
    usePicture: 'Include screenshot', choosePictures: (count: number) =>
      `${count} of ${MAX_ATTACHMENTS} screenshot slots selected. Select screenshots in the steps.`,
    moreRequests: 'Show more requests',
    requestBody: 'Request body', responseBody: 'Response body', readingBody: 'Loading body…', empty: 'No actions were recorded.',
    bodyStates: {
      empty: 'No body.', unavailable: 'The body is unavailable.', protected: 'Sensitive or cross-origin body hidden.',
      unsupported: 'The body format is outside the capture scope.', 'too-large': 'The body exceeds the capture limit.',
    },
    saveToWorkspace: 'Save recording details to the working folder', openRecording: 'View recording', recordingCount: 'recorded actions',
    saveRevision: 'Save new revision', revisionSaved: 'Revision saved', discardEdits: 'Discard edits',
    exportDev: 'Export JustDo format', exportedDev: 'JustDo recording exported',
    detailsUnavailable: 'The network details file is unavailable. The recorded steps are included.',
    detailsNeedWorkspace: 'A writable working folder is required to attach network details to a message.',
    exportFailed: 'Could not save recording details. Check that the working folder is writable and try again.',
    lengthExceeded: 'The demonstration exceeds 64,000 characters. Reduce what will be added to the composer.',
    sendHint: 'Keep editing in the message composer after adding', failed: 'The action did not complete. Try again.',
    imageFailed: 'Unable to add screenshots. Check the conversation and available attachment slots.',
  },
};

type Copy = typeof labels.en | typeof labels.zh;
const inlineTextLimit = 64_000;
const actionIcons: Partial<Record<BrowserStep['kind'], typeof GlobeAltIcon>> = {
  page: ArrowTopRightOnSquareIcon, click: CursorArrowRaysIcon, scroll: ArrowsUpDownIcon,
  picture: PhotoIcon, note: ChatBubbleLeftEllipsisIcon, input: Bars3BottomLeftIcon,
  key: KeyIcon, drag: ArrowsUpDownIcon, navigate: ArrowTopRightOnSquareIcon,
  openTab: ArrowTopRightOnSquareIcon, switchTab: ArrowTopRightOnSquareIcon,
};

function stepLabel(step: BrowserStep, t: Copy) {
  return step.kind === 'note' ? t.selection : t[step.kind];
}

function stepTitle(step: BrowserStep, t: Copy) {
  if (step.kind === 'picture') return 'browser-' + step.id + '.jpg';
  if (step.kind === 'scroll' && (step.text === 'up' || step.text === 'down')) return t[step.text];
  return step.sensitive ? t.protectedField : step.target?.name || step.text || step.address || stepLabel(step, t);
}

function stepParameter(step: BrowserStep, t: Copy, edited?: string) {
  if (step.sensitive) return undefined;
  const scroll = step.interaction?.scroll;
  if (scroll) return (scroll.scope === 'page' ? t.viewport : t.scrollRegion) + ' · ' + scroll.x + ', ' + scroll.y + ' px';
  const options = step.interaction?.options;
  if (options?.length) return options.map(option => option.label || option.value).join(', ');
  if (step.kind === RecordingAction.Drag) {
    const destination = step.interaction?.destinationElement?.name || step.interaction?.destination;
    if (destination) return t.destination + ' · ' + destination;
  }
  const value = edited ?? step.value;
  if (step.kind === RecordingAction.Key) return [...new Set([...(step.interaction?.modifiers ?? []), value].filter(Boolean))].join(' + ');
  return value;
}

function ElementDetails({ target, t, showState }: { target: BrowserRecordingTarget; t: Copy; showState: boolean }) {
  const rows: [string, string | undefined][] = [
    [t.tag, target.tag], [t.elementName, target.name], [t.role, target.role],
    [t.selector, target.selector], [t.frame, target.frameUrl],
  ];
  const bounds = target.bounds;
  if (bounds) rows.push([t.bounds, bounds.x + ', ' + bounds.y + ' · ' + bounds.width + ' × ' + bounds.height + ' px']);
  for (const [name, value] of Object.entries(target.attributes ?? {})) rows.push([t.attributes + ' · ' + name, value]);
  if (showState) {
    for (const [name, value] of Object.entries(target.state ?? {})) rows.push([t.state + ' · ' + name, String(value)]);
  }
  const scopeRows = target.scopes ?? [];
  return <details className="recording-disclosure recording-element-details">
    <summary><CodeBracketIcon aria-hidden="true" />{t.element}<ChevronDownIcon className="recording-chevron" aria-hidden="true" /></summary>
    <dl className="recording-detail-body">
      {rows.map(([name, value]) => value ? <DetailRow key={name} label={name} value={value} /> : null)}
      {scopeRows.map((scope, index) => <DetailRow key={index} label={scope.kind === 'frame' ? t.frame : 'Shadow DOM'}
        value={scope.url || scope.selector} />)}
    </dl>
    {!!target.locators?.length && <div className="recording-element-code">
      <strong>{t.locators}</strong>
      <ul>{target.locators.map((locator, index) => <li key={index}><code>{locator.kind} · {locator.value}
        {locator.name ? ' · ' + locator.name : ''}</code></li>)}</ul>
    </div>}
    {target.html && <div className="recording-element-code">
      <strong>{t.html}</strong>
      <pre><code>{target.html}</code></pre>
    </div>}
  </details>;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return <><dt>{label}</dt><dd>{value}</dd></>;
}

function observationLabels(step: BrowserStep, related: BrowserStep[], t: Copy): [string, string][] {
  const values: [string, string][] = [];
  for (const event of [step, ...related]) {
    const observed = event.interaction?.observed;
    if (!observed) continue;
    if (observed.url) values.push([t.address, observed.url]);
    for (const message of observed.messages ?? []) values.push([t.observed, message]);
    for (const [name, value] of Object.entries(observed.state ?? {})) {
      values.push([t.state + ' · ' + name, String(value)]);
    }
  }
  return values;
}

function InteractionDetails({ step, related, t }: { step: BrowserStep; related: BrowserStep[]; t: Copy }) {
  const pointer = step.interaction?.pointer;
  const observed = observationLabels(step, related, t);
  if (!pointer && !observed.length) return null;
  return <details className="recording-disclosure recording-interaction-details">
    <summary><DocumentTextIcon aria-hidden="true" />{observed.length ? t.observed : t.pointer}
      <ChevronDownIcon className="recording-chevron" aria-hidden="true" /></summary>
    <dl className="recording-detail-body">
      {pointer && <DetailRow label={t.pointer} value={pointer.x + ', ' + pointer.y + ' px'} />}
      {observed.map(([label, value], index) => <DetailRow key={index} label={label} value={value} />)}
    </dl>
  </details>;
}

function requestOutcome(row: BrowserExchange, t: Copy) {
  if (row.failure) return t[row.failure];
  if (row.outcome === 'failed') return t.failedRequest;
  if (row.outcome === 'redirected' || row.outcome === 'cancelled') return t[row.outcome];
  return row.status ? undefined : row.outcome === 'complete' ? t.complete : t.incomplete;
}

function requestLabel(row: BrowserExchange, t: Copy, steps?: readonly BrowserStep[]) {
  const index = steps?.findIndex(step => step.id === row.step) ?? -1;
  return [row.address || t.requestSite + ' ' + row.site, index >= 0 && t.step + ' ' + (index + 1),
    row.resource && t[row.resource], row.crossOrigin && t.crossOrigin, row.status, requestOutcome(row, t),
    row.milliseconds + ' ms'].filter(Boolean).join(' · ');
}

type ReadBody = (row: number, direction: RecordingBodyDirection) => Promise<RecordingBody | undefined>;

function RequestBody({ row, t, read }: { row: BrowserExchange; t: Copy; read: ReadBody }) {
  const [direction, choose] = useState<RecordingBodyDirection>();
  const [body, setBody] = useState<{ direction: RecordingBodyDirection; value: RecordingBody }>();
  const bodyState = direction && row.bodies?.[direction];
  useEffect(() => {
    if (!direction || bodyState !== 'saved') return;
    let active = true;
    void read(row.id, direction).catch(() => undefined).then(value => {
      if (active) setBody({ direction, value: value ?? { state: 'unavailable' } });
    });
    return () => { active = false; };
  }, [bodyState, direction, read, row.id]);
  if (!row.bodies) return null;
  const loaded = body?.direction === direction ? body?.value : undefined;
  return <div className="recording-request-bodies">
    {(['request', 'response'] as const).map(item => row.bodies?.[item] &&
      <button key={item} className="recording-button" type="button" aria-expanded={direction === item} onClick={() => {
        setBody(undefined);
        choose(value => value === item ? undefined : item);
      }}>{item === 'request' ? t.requestBody : t.responseBody}</button>)}
    {bodyState === 'saved' ? loaded?.state === 'saved' ? <pre>{loaded.text}</pre>
      : <p role="status">{loaded ? t.bodyStates[loaded.state] : t.readingBody}</p>
      : bodyState && <p role="status">{t.bodyStates[bodyState]}</p>}
  </div>;
}

function RequestList({ rows, t, busy, excluded, select, remove, readBody, readOnly }: {
  rows: BrowserExchange[]; t: Copy; busy: boolean; excluded: ReadonlySet<number>; readOnly: boolean;
  select(id: number, include: boolean): void; remove(id: number): void;
  readBody?: ReadBody;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(40);
  if (!rows.length) return null;
  return <details className="recording-network recording-disclosure" data-recording-requests={rows.length}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><GlobeAltIcon aria-hidden="true" />{t.requests} · {rows.length}<ChevronDownIcon className="recording-chevron" aria-hidden="true" /></summary>
    {open && <>
      <ul className="recording-network-list">
        {rows.slice(0, limit).map(row => <li className="recording-network-request" key={row.id} data-request={row.id}>
          {!readOnly && <input type="checkbox" aria-label={t.useRequest + ' · ' + row.method + ' · ' + (row.address || row.id)}
            disabled={busy} checked={!excluded.has(row.id)} onChange={event => select(row.id, event.currentTarget.checked)} />}
          <strong>{row.method}</strong>
          <span>{requestLabel(row, t)}</span>
          {!readOnly && <button type="button" className="recording-icon-button" data-remove-evidence={row.id}
            aria-label={t.remove + ' ' + t.requests + ' ' + row.method} title={t.remove}
            disabled={busy} onClick={() => remove(row.id)}><TrashIcon aria-hidden="true" /></button>}
          {readBody && <RequestBody row={row} t={t} read={readBody} />}
        </li>)}
      </ul>
      {rows.length > limit && <button type="button" className="recording-button recording-network-more"
        onClick={() => setLimit(current => current + 40)}>{t.moreRequests}</button>}
    </>}
  </details>;
}

function Screenshot({ row, image, label, removeLabel, inline, busy, view, remove, selection }: {
  row: BrowserStep; image: string; label: string; removeLabel: string; inline: boolean; busy: boolean;
  view(image: string): void; remove(id: number): void;
  selection?: { label: string; checked: boolean; disabled: boolean; change(id: number, selected: boolean): void };
}) {
  return <figure className="recording-screenshot" data-step={inline ? 'picture' : undefined}>
    <button type="button" className="recording-screenshot-preview" title={label} onClick={() => view(image)}>
      <img src={image} alt={label} />
    </button>
    {inline && <button type="button" className="recording-icon-button recording-screenshot-delete"
      title={removeLabel} aria-label={removeLabel} data-remove-evidence={row.id} disabled={busy} onClick={() => remove(row.id)}>
      <XMarkIcon aria-hidden="true" />
    </button>}
    {selection && <label className="recording-screenshot-select">
      <input type="checkbox" aria-label={selection.label + ' · ' + label} checked={selection.checked}
        disabled={selection.disabled} data-select-picture={row.id}
        onChange={event => selection.change(row.id, event.currentTarget.checked)} />
      {selection.label}
    </label>}
  </figure>;
}

export function BrowserRecordingReview({ recording, initialRevision, readOnly = false, act, preview, attach,
  exportRecording, readBody, onDraft, onClose }: {
  recording: BrowserRecording;
  initialRevision?: Pick<RecordingOpenedRevision, 'title' | 'note' | 'reference' | 'external'>;
  readOnly?: boolean;
  act(action: RecordingReviewAction): Promise<boolean>;
  preview(step: number): Promise<string | undefined>;
  attach(steps: number[]): Promise<SelectedAttachment[] | undefined>;
  exportRecording?(selection: RecordingReviewExport): Promise<string | undefined>;
  readBody?: ReadBody;
  onDraft: DemoDraft;
  onClose(): void;
}) {
  const t = labels[useLanguage()];
  const steps = recording.recording ? [] : recording.steps;
  const requests = recording.recording ? [] : recording.requests;
  const [title, setTitle] = useState(initialRevision?.title ?? '');
  const [note, setNote] = useState(initialRevision?.note ?? '');
  const [stepNotes, setStepNotes] = useState<Record<number, string>>(() =>
    Object.fromEntries(recording.steps.flatMap(step => step.note ? [[step.id, step.note]] : [])));
  const [editedValues, setEditedValues] = useState<Record<number, string>>({});
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [includePictures, setIncludePictures] = useState(false);
  const [pictureIds, setPictureIds] = useState<ReadonlySet<number>>(() => new Set());
  const [includeRequests, setIncludeRequests] = useState(!!initialRevision && recording.requests.length > 0);
  const [excludedRequests, setExcludedRequests] = useState<ReadonlySet<number>>(() => new Set());
  const [writeDetails, setWriteDetails] = useState(false);
  const [revisionReference, setRevisionReference] = useState(initialRevision?.reference);
  const [devExportReference, setDevExportReference] = useState<string>();
  const [previews, setPreviews] = useState<Record<number, string | undefined>>({});
  const [largePreview, setLargePreview] = useState<string>();
  const [error, setError] = useState<'action' | 'image' | 'export' | 'length'>();
  const [operating, setOperating] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<number>();
  const operation = useRef(false);
  const mounted = useRef(false);
  const recordingResumed = useRef(false);
  const imageDialog = useRef<HTMLDialogElement>(null);
  const privacyId = useId();
  const shots = steps.filter(step => step.kind === 'picture' &&
    (step.captureFor === undefined || !Object.hasOwn(editedValues, step.captureFor)));
  const shotIds = shots.map(step => step.id).join(',');
  const availableShots = shots.filter(shot => !!previews[shot.id]);
  const approvedShots = includePictures ? availableShots.filter(shot => pictureIds.has(shot.id)) : [];
  const approvedIds = new Set(approvedShots.map(shot => shot.id));
  const busy = operating || (pendingRemoval !== undefined && (steps.some(row => row.id === pendingRemoval) ||
    requests.some(row => row.id === pendingRemoval)));
  const sourceIds = new Set(steps.filter(step => step.kind !== 'picture' && step.kind !== RecordingAction.Observe).map(step => step.id));
  const standalone = steps.filter(step => {
    if (step.kind === 'picture') return step.captureFor === undefined || !sourceIds.has(step.captureFor);
    if (step.kind === RecordingAction.Observe) return step.relatedStep === undefined || !sourceIds.has(step.relatedStep);
    return true;
  });
  const stepIds = new Set(standalone.map(step => step.id));
  const chosen = standalone.filter(step => step.kind !== 'picture' || approvedIds.has(step.id));
  const chosenRequests = includeRequests ? requests.filter(row => !excludedRequests.has(row.id)) : [];
  const keepDetails = !!exportRecording && (writeDetails || includeRequests);
  const visibleReference = revisionReference ?? recording.reference;
  const picturesByStep = new Map<number, BrowserStep[]>();
  for (const shot of shots) {
    if (shot.captureFor === undefined || !sourceIds.has(shot.captureFor)) continue;
    const entries = picturesByStep.get(shot.captureFor) ?? [];
    entries.push(shot);
    picturesByStep.set(shot.captureFor, entries);
  }
  const observationsByStep = new Map<number, BrowserStep[]>();
  for (const step of steps) {
    if (step.kind !== RecordingAction.Observe || step.relatedStep === undefined || !sourceIds.has(step.relatedStep)) continue;
    const entries = observationsByStep.get(step.relatedStep) ?? [];
    entries.push(step);
    observationsByStep.set(step.relatedStep, entries);
  }
  const requestGroups = new Map<number | undefined, BrowserExchange[]>();
  for (const row of requests) {
    const group = row.step !== undefined && stepIds.has(row.step) && !Object.hasOwn(editedValues, row.step) ? row.step : undefined;
    const entries = requestGroups.get(group) ?? [];
    entries.push(row);
    requestGroups.set(group, entries);
  }

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (!recording.recording) return;
    recordingResumed.current = true;
    setIncludePictures(false);
    setPictureIds(new Set());
    setIncludeRequests(false);
    setWriteDetails(false);
  }, [recording.recording]);

  useEffect(() => {
    let current = true;
    const ids = shotIds ? shotIds.split(',').map(Number) : [];
    void Promise.all(ids.map(async id => [id, await preview(id).catch(() => undefined)] as const)).then(rows => {
      if (current) setPreviews(Object.fromEntries(rows));
    });
    return () => { current = false; };
  }, [preview, shotIds]);

  useLayoutEffect(() => {
    if (largePreview) imageDialog.current?.showModal();
  }, [largePreview]);

  async function remove(id?: number) {
    if (operation.current || busy) return;
    operation.current = true;
    setOperating(true);
    setError(undefined);
    const ok = await act(id === undefined ? 'clear' : { type: 'remove', id }).catch(() => false);
    operation.current = false;
    if (!mounted.current) return;
    setOperating(false);
    if (!ok) { setError('action'); return; }
    if (id === undefined) { onClose(); return; }
    setPendingRemoval(id);
    togglePictures(false);
    setIncludeRequests(false);
    if (Object.hasOwn(stepNotes, id)) {
      setStepNotes(current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    if (Object.hasOwn(editedValues, id)) {
      setEditedValues(current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }

  function editValue(step: BrowserStep, value: string) {
    setEditedValues(current => {
      const next = { ...current };
      if (value === step.value) delete next[step.id];
      else next[step.id] = value;
      return next;
    });
    togglePictures(false);
    setIncludeRequests(false);
  }

  function togglePictures(include: boolean) {
    setIncludePictures(include);
    setPictureIds(new Set(include && shots.length <= MAX_ATTACHMENTS ? availableShots.map(shot => shot.id) : []));
  }

  function selectPicture(id: number, selected: boolean) {
    if (!includePictures || !availableShots.some(shot => shot.id === id)) return;
    setPictureIds(current => {
      const next = new Set(availableShots.filter(shot => current.has(shot.id)).map(shot => shot.id));
      if (!selected) next.delete(id);
      else if (next.size < MAX_ATTACHMENTS) next.add(id);
      return next;
    });
  }

  function selectRequest(id: number, include: boolean) {
    setExcludedRequests(current => {
      const next = new Set(current);
      if (include) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function titleAndNotes() {
    const heading = title.trim() || t.review;
    const notes = note.trim();
    return { heading, notes, lines: notes ? [heading, notes] : [heading] };
  }

  function draftText(reference?: string) {
    const { lines } = titleAndNotes();
    for (const [index, step] of chosen.entries()) {
      const heading = stepTitle(step, t);
      const value = stepParameter(step, t, editedValues[step.id]);
      const stepNote = stepNotes[step.id]?.trim();
      lines.push((index + 1) + '. ' + stepLabel(step, t) + ' · ' + heading +
        (!step.address || heading === step.address ? '' : ' (' + step.address + ')'));
      if (value !== undefined) lines.push('   ' + t.value + ' · ' + JSON.stringify(value));
      if (!step.sensitive && step.target?.selector) lines.push('   ' + t.selector + ' · ' + step.target.selector);
      if (!step.sensitive && !Object.hasOwn(editedValues, step.id)) {
        for (const [label, observation] of observationLabels(step, observationsByStep.get(step.id) ?? [], t)) {
          lines.push('   ' + label + ' · ' + JSON.stringify(observation));
        }
      }
      if (approvedShots.length) {
        const linked = picturesByStep.get(step.id)?.filter(shot => approvedIds.has(shot.id));
        if (linked?.length) lines.push('   ' + t.picture + ' · ' + linked.map(shot => stepTitle(shot, t)).join(', '));
      }
      if (stepNote) lines.push('   ' + stepNote);
    }
    if (reference) {
      const link = '[' + t.openRecording + '](./' + reference + ')';
      lines.push(link);
      const full = lines.join('\n');
      return full.length > inlineTextLimit ? [
        ...titleAndNotes().lines, chosen.length + ' ' + t.recordingCount, link,
      ].join('\n') : full;
    }
    return lines.join('\n');
  }

  function reviewExport(): RecordingReviewExport {
    const { heading, notes } = titleAndNotes();
    const selected = new Set(chosen.map(step => step.id));
    for (const shot of approvedShots) selected.add(shot.id);
    for (const [stepId, observations] of observationsByStep) {
      if (selected.has(stepId) && !Object.hasOwn(editedValues, stepId)) {
        for (const observation of observations) selected.add(observation.id);
      }
    }
    return {
      title: heading,
      ...(notes && { note: notes }),
      steps: steps.filter(step => selected.has(step.id)).map(step => ({
        id: step.id,
        ...(stepNotes[step.id]?.trim() && { note: stepNotes[step.id].trim() }),
        ...(Object.hasOwn(editedValues, step.id) && { value: editedValues[step.id] }),
      })),
      requests: chosenRequests.map(row => row.id),
    };
  }

  async function add() {
    if (operation.current || busy) return;
    const inline = draftText();
    if (!keepDetails && inline.length > inlineTextLimit) { setError('length'); return; }
    recordingResumed.current = false;
    operation.current = true;
    setOperating(true);
    setError(undefined);
    let images: SelectedAttachment[] | undefined;
    let added = false;
    try {
      images = approvedShots.length
        ? await attach(approvedShots.map(step => step.id)).catch(() => undefined) : [];
      if (!mounted.current || recordingResumed.current) return;
      if (!images) { setError('image'); return; }
      let reference: string | undefined;
      if (keepDetails && exportRecording) {
        reference = await exportRecording(reviewExport()).catch(() => undefined);
        if (!mounted.current || recordingResumed.current) return;
        if (!reference && !chosen.length) { setError('export'); return; }
      }
      const message = reference ? draftText(reference) : inline + (keepDetails ? '\n' + t.detailsUnavailable : '');
      if (message.length > inlineTextLimit) { setError('length'); return; }
      onDraft(message, images);
      added = true;
      onClose();
    } finally {
      operation.current = false;
      if (mounted.current) setOperating(false);
      if (!added) for (const image of images ?? []) void window.harness.detach(image.token).catch(() => {});
    }
  }

  const removeRow = (id: number) => void remove(id);
  async function saveRevision(format?: RecordingReviewExport['format']) {
    if (operation.current || busy || !exportRecording) return;
    const selection = reviewExport();
    if (!selection.steps.length && !selection.requests.length) return;
    recordingResumed.current = false;
    operation.current = true;
    setOperating(true);
    setError(undefined);
    try {
      const reference = await exportRecording(format ? { ...selection, format } : selection).catch(() => undefined);
      if (!mounted.current || recordingResumed.current) return;
      if (!reference) setError('export');
      else if (format === 'dev') setDevExportReference(reference);
      else setRevisionReference(reference);
    } finally {
      operation.current = false;
      if (mounted.current) setOperating(false);
    }
  }
  if (recording.recording) return null;
  return <section id="browser-recording-review" role="tabpanel" aria-label={t.review} aria-busy={busy}
    className="recording-editor">
    <header className="recording-editor-header">
      <div className="recording-heading-row">
        <span className="recording-brand-icon"><VideoCameraIcon aria-hidden="true" /></span>
        <div className="recording-heading"><h2>{t.review}</h2>
          <p>{initialRevision?.external ? t.externalSubtitle : readOnly ? t.historySubtitle : t.subtitle}</p>
        </div>
        <button type="button" id="browser-close-recording-review" className="recording-icon-button"
          aria-label={t.close} title={t.close} onClick={onClose}><XMarkIcon aria-hidden="true" /></button>
      </div>
      <div className="recording-summary-row">
        <span className="recording-count"><DocumentTextIcon aria-hidden="true" />
          {t.steps} · {standalone.length}{requests.length > 0 && ' · ' + t.requests + ' ' + requests.length}
        </span>
        {!readOnly && <button type="button" className="recording-help" aria-expanded={showPrivacy} aria-controls={privacyId}
          onClick={() => setShowPrivacy(open => !open)}>
          <ShieldCheckIcon aria-hidden="true" />{t.privacy}<ChevronDownIcon aria-hidden="true" />
        </button>}
      </div>
      <p id={privacyId} className="recording-help-content" hidden={!showPrivacy}>{t.privacyHelp}</p>
    </header>
    <div className="recording-editor-scroll">
      <div className="recording-metadata">
        <label><span>{t.title}</span><input id="browser-recording-title" className="recording-title-input"
          maxLength={160} disabled={busy} readOnly={readOnly} value={title} onChange={event => setTitle(event.target.value)} placeholder={t.titlePlaceholder} /></label>
        {(!readOnly || note) && <textarea id="browser-recording-note" aria-label={t.note} rows={2} maxLength={2000}
          disabled={busy} readOnly={readOnly} value={note} onChange={event => setNote(event.target.value)} placeholder={t.notePlaceholder} />}
      </div>
      {standalone.length > 0 && <div className="recording-section-label"><span>{t.steps}</span>{!readOnly && <span>{t.edit}</span>}</div>}
      <ol className="recording-steps">
        {standalone.map((step, index) => {
          const Icon = actionIcons[step.kind] ?? CursorArrowRaysIcon;
          const heading = step.kind === 'picture' ? t.picture : stepTitle(step, t);
          const value = stepParameter(step, t, editedValues[step.id]);
          const linked = step.kind === 'picture' ? [step] : picturesByStep.get(step.id) ?? [];
          const available = linked.filter(shot => previews[shot.id]);
          const edited = Object.hasOwn(editedValues, step.id);
          return <li key={step.id} className="recording-step" data-step={step.kind}>
            <div className="recording-step-heading">
              <span className="recording-step-number">{String(index + 1).padStart(2, '0')}</span>
              <div className="recording-step-title">
                <span className="recording-action-label"><Icon aria-hidden="true" />{stepLabel(step, t)}</span>
                <h3 title={heading}>{heading}</h3>
              </div>
              {!readOnly && <button type="button" className="recording-button recording-button--danger recording-delete-step"
                title={t.remove} aria-label={t.remove + ' ' + (index + 1)} data-remove-evidence={step.id}
                disabled={busy} onClick={() => removeRow(step.id)}><TrashIcon aria-hidden="true" /><span>{t.remove}</span></button>}
            </div>
            <div className="recording-step-body">
              <div className="recording-step-content">
                {step.address && <div className="recording-source" title={step.address}>
                  <GlobeAltIcon aria-hidden="true" /><span>{step.address}</span>
                </div>}
                {step.sensitive ? <p className="recording-protected"><ShieldCheckIcon aria-hidden="true" />{t.protectedField}</p> :
                  value !== undefined && <label className="recording-step-value">
                    <span>{step.kind === RecordingAction.Input ? t.inputValue : t.value}</span>
                    {step.kind === RecordingAction.Input && !readOnly ? <textarea rows={2} maxLength={2000} value={value}
                      aria-label={t.inputValue + ' ' + (index + 1)} data-recording-step-value={step.id} disabled={busy}
                      onChange={event => editValue(step, event.currentTarget.value)} /> : <output>{value}</output>}
                  </label>}
                {edited && <p className="recording-protected">{t.editedValue}</p>}
                {!step.sensitive && step.target && <ElementDetails target={step.target} t={t} showState={!edited} />}
                {!step.sensitive && !edited &&
                  <InteractionDetails step={step} related={observationsByStep.get(step.id) ?? []} t={t} />}
                {step.address && <details className="recording-disclosure recording-disclosure--page">
                  <summary><GlobeAltIcon aria-hidden="true" />{t.pageDetails}<ChevronDownIcon className="recording-chevron" aria-hidden="true" /></summary>
                  <dl className="recording-detail-body">
                    {['page', RecordingAction.Navigate, RecordingAction.OpenTab, RecordingAction.SwitchTab, RecordingAction.CloseTab]
                      .includes(step.kind) && step.text && <DetailRow label={t.pageTitle} value={step.text} />}
                    <DetailRow label={t.address} value={step.address} />
                  </dl>
                </details>}
                {linked.length > 0 && !available.length && linked.every(shot => Object.hasOwn(previews, shot.id)) &&
                  !busy && <p className="recording-protected">
                  <PhotoIcon aria-hidden="true" />{t.imageUnavailable}
                </p>}
                {(!readOnly || stepNotes[step.id]) && <label className="recording-step-note"><ChatBubbleLeftEllipsisIcon aria-hidden="true" />
                  <input aria-label={t.stepNote + ' ' + (index + 1)} data-recording-step-note={step.id} maxLength={2000} disabled={busy}
                    value={stepNotes[step.id] ?? ''} readOnly={readOnly} placeholder={t.stepNotePlaceholder}
                    onChange={event => {
                      const value = event.currentTarget.value;
                      setStepNotes(current => ({ ...current, [step.id]: value }));
                    }} />
                </label>}
              </div>
              {!!available.length && <div className="recording-step-images">
                {available.map((shot, imageIndex) => {
                  const label = t.picture + ' ' + (index + 1) + (available.length > 1 ? '.' + (imageIndex + 1) : '');
                  return <Screenshot key={shot.id} row={shot} image={previews[shot.id]!}
                    label={label} removeLabel={t.remove + ' ' + label} inline={step.kind !== 'picture'} busy={busy}
                    selection={includePictures ? { label: t.usePicture, checked: approvedIds.has(shot.id),
                      disabled: busy || (!approvedIds.has(shot.id) && approvedShots.length >= MAX_ATTACHMENTS),
                      change: selectPicture } : undefined}
                    view={setLargePreview} remove={removeRow} />;
                })}
              </div>}
            </div>
            <RequestList rows={requestGroups.get(step.id) ?? []} t={t} busy={busy} excluded={excludedRequests} readBody={readBody} readOnly={readOnly}
              select={selectRequest} remove={removeRow} />
          </li>;
        })}
      </ol>
      <RequestList rows={requestGroups.get(undefined) ?? []} t={t} busy={busy} excluded={excludedRequests} readBody={readBody} readOnly={readOnly}
        select={selectRequest} remove={removeRow} />
      {!standalone.length && !requests.length && <div className="recording-empty"><DocumentTextIcon aria-hidden="true" /><p>{t.empty}</p></div>}
    </div>
    <footer className="recording-editor-footer">
      {!readOnly && (shots.length > 0 || requests.length > 0 || exportRecording ? <div className="recording-consent">
        {shots.length > 0 && <label><input type="checkbox" id="browser-include-pictures" checked={includePictures}
          disabled={!availableShots.length || busy} onChange={event => togglePictures(event.target.checked)} />{t.includePictures}</label>}
        {includePictures && <span role="status" id="browser-picture-selection-count">{t.choosePictures(approvedShots.length)}</span>}
        {requests.length > 0 && <label><input type="checkbox" id="browser-include-requests" checked={includeRequests && !!exportRecording}
          disabled={busy || !exportRecording} onChange={event => setIncludeRequests(event.target.checked)} />{t.includeRequests}</label>}
        {exportRecording && <label><input type="checkbox" id="browser-save-details" checked={writeDetails}
          disabled={busy} onChange={event => setWriteDetails(event.target.checked)} />{t.saveToWorkspace}</label>}
        {requests.length > 0 && !exportRecording && <span>{t.detailsNeedWorkspace}</span>}
      </div> : <span className="recording-footer-hint"><CheckIcon aria-hidden="true" />{t.sendHint}</span>)}
      {error && <p className="recording-review-error" role="alert">{
        error === 'length' ? t.lengthExceeded : error === 'export' ? t.exportFailed : error === 'image' ? t.imageFailed : t.failed
      }</p>}
      {visibleReference && <p className="recording-revision-reference" role="status">
        {t.revisionSaved} · <code>{visibleReference}</code>
      </p>}
      {devExportReference && <p className="recording-revision-reference" role="status">
        {t.exportedDev} · <code>{devExportReference}</code>
      </p>}
      {!readOnly && <div className="recording-footer-actions">
        <button type="button" id="browser-clear-demo" className="recording-button recording-button--danger"
          disabled={busy || (!steps.length && !requests.length)} onClick={() => void remove()}>
          <TrashIcon aria-hidden="true" />{initialRevision ? t.discardEdits : t.discard}
        </button>
        {exportRecording && <button type="button" id="browser-save-recording-revision" className="recording-button"
          disabled={busy || (!chosen.length && !chosenRequests.length)} onClick={() => void saveRevision()}>{t.saveRevision}</button>}
        {exportRecording && <button type="button" id="browser-export-recording-dev" className="recording-button"
          disabled={busy || (!chosen.length && !chosenRequests.length)} onClick={() => void saveRevision('dev')}>{t.exportDev}</button>}
        <button type="button" id="browser-add-demo" className="recording-button recording-button--primary"
          disabled={busy || (includePictures && !approvedShots.length) || (!chosen.length && !(keepDetails && chosenRequests.length))}
          onClick={() => void add()}><ArrowRightIcon aria-hidden="true" />{t.add}</button>
      </div>}
    </footer>
    {largePreview && <dialog ref={imageDialog} className="recording-picture-dialog" aria-label={t.picture}
      onClose={() => setLargePreview(undefined)}>
      <button type="button" className="recording-icon-button" aria-label={t.close}
        onClick={() => imageDialog.current?.close()}><XMarkIcon aria-hidden="true" /></button>
      <img src={largePreview} alt={t.picture} />
    </dialog>}
  </section>;
}
