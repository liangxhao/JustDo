import { Menu, type BrowserWindow, type WebContents, type WebFrameMain } from 'electron';

import {
  BrowserRecordingGuestChannel as Guest, parseRecordingGuestEvent, RecordingAction as Action, recordingPageTitle,
  recordingText, recordingUrl, type BrowserRecordingGuestReady,
} from '../../../shared/browser/browser-recording-guest.js';
import { demoLimit, type BrowserStep, type RecordingReviewExport } from '../../../shared/browser/browser.js';
import { exchanges, screenshot } from './browser-evidence.js';

type GuestLease = {
  web: WebContents;
  frame: WebFrameMain;
  url: string;
  epoch: number;
  documentId?: string;
  sequence: number;
  steps: Map<number, number>;
  finish?: () => void;
};

type PictureProof = { lease: GuestLease; id: string; resolve(revision?: number): void };

const captureActions = new Set<string>([Action.Click, Action.DoubleClick, Action.Input, Action.Select, Action.Key,
  Action.Drag, Action.Navigate, Action.OpenTab, Action.SwitchTab]);
const maxRecordingTime = 30 * 60 * 1000;
const guestDrainTimeout = 450;

export function browserDemonstration(options: {
  win: BrowserWindow;
  current(): WebContents | undefined;
  address(url: string): string | undefined;
  publish(): void;
  zh(): boolean;
}) {
  const { win, current, address, publish, zh } = options;
  let recording = false;
  let paused = false;
  let recordingId = 0;
  let reviewRevision = 0;
  let epoch = 0;
  let generation = 0;
  let controlOperation = 0;
  let stopping = false;
  let lease: GuestLease | undefined;
  let retiring: GuestLease | undefined;
  let steps: BrowserStep[] = [];
  let sequence = 0;
  let lastAction: { id: number; time: number } | undefined;
  let lastPage: { web: WebContents; url: string } | undefined;
  let nextVisit: BrowserStep['kind'] = 'page';
  let pictures = false;
  let network = false;
  let capturing = false;
  let lifeTimer: ReturnType<typeof setTimeout> | undefined;
  let pictureTimer: ReturnType<typeof setTimeout> | undefined;
  let retireTimer: ReturnType<typeof setTimeout> | undefined;
  let pictureProof: PictureProof | undefined;
  let proofSequence = 0;
  const images = new Map<number, Buffer>();
  const measured = exchanges(current, publish, () => ++sequence);

  function sendControl(target: GuestLease, active: boolean) {
    if (target.web.isDestroyed()) return false;
    try {
      target.frame.send(Guest.Control, { epoch: target.epoch, active });
      return true;
    } catch { return false; }
  }

  function finishRetiring() {
    clearTimeout(retireTimer);
    retiring = undefined;
  }

  function releaseGuest(drain = false) {
    const previous = lease;
    lease = undefined;
    if (!previous) return;
    if (drain && previous.documentId) {
      finishRetiring();
      retiring = previous;
      retireTimer = setTimeout(finishRetiring, guestDrainTimeout);
    }
    previous.finish?.();
    if (!sendControl(previous, false) && retiring === previous) finishRetiring();
  }

  function resetPictures() {
    generation++;
    capturing = false;
    clearTimeout(pictureTimer);
    pictureProof?.resolve();
  }

  function invalidate(navigating?: WebContents) {
    releaseGuest(recording && !paused && !stopping);
    resetPictures();
    lastAction = undefined;
    if (navigating) {
      if (lastPage?.web === navigating || nextVisit === 'page') nextVisit = Action.Navigate;
      lastPage = undefined;
      measured.navigate(navigating);
    } else measured.reset();
  }

  function stop() {
    controlOperation++;
    stopping = true;
    finishRetiring();
    invalidate();
    clearTimeout(lifeTimer);
    recording = paused = pictures = network = stopping = false;
  }

  function clear() {
    stop();
    reviewRevision++;
    images.clear();
    measured.clear();
    steps = [];
    lastPage = undefined;
  }

  function append(kind: BrowserStep['kind'], url: string, text: string, details: Partial<BrowserStep> = {}, associate = true) {
    const safe = address(url);
    if (!safe || steps.length >= demoLimit.steps) return;
    const display = recordingUrl(safe);
    if (!display) return;
    const id = ++sequence;
    const step = { ...details, id, kind, address: display, text: recordingText(text, 400) };
    steps.push(step);
    if (associate && kind !== 'picture' && kind !== Action.Observe) lastAction = { id, time: performance.now() };
    return step;
  }

  async function capture(captureFor?: number) {
    const web = current();
    if (!web || !recording || paused || stopping || !pictures || capturing || images.size >= demoLimit.pictures ||
        steps.length >= demoLimit.steps || (captureFor !== undefined && !steps.some(step => step.id === captureFor))) return false;
    const url = web.getURL();
    const target = lease;
    if (!address(url) || web.isLoadingMainFrame() || !target?.documentId || target.web !== web) return false;
    const revision = generation;
    const valid = () => generation === revision && current() === web && !web.isLoadingMainFrame() && web.getURL() === url;
    capturing = true;
    try {
      let screenshotRevision: number | undefined;
      const result = await screenshot(web, valid, async () => {
        const revision = await picturePermission(target);
        if (revision === undefined) return false;
        screenshotRevision ??= revision;
        return screenshotRevision === revision;
      });
      if (!result || !valid() || result.length + [...images.values()].reduce((sum, image) => sum + image.length, 0) >
          demoLimit.pictureBytes) return false;
      const step = append('picture', url, '', captureFor === undefined ? {} : { captureFor });
      if (!step) return false;
      images.set(step.id, result);
      publish();
      return true;
    } catch { return false; }
    finally { if (revision === generation) capturing = false; }
  }

  function picturePermission(target: GuestLease) {
    return new Promise<number | undefined>(resolve => {
      const id = 'picture:' + ++proofSequence;
      const timer = setTimeout(() => finish(), 350);
      function finish(revision?: number) {
        clearTimeout(timer);
        if (pictureProof?.id === id) pictureProof = undefined;
        resolve(revision);
      }
      pictureProof = { lease: target, id, resolve: finish };
      try { target.frame.send(Guest.Capture, id); } catch { finish(); }
    });
  }

  function schedulePicture(step: BrowserStep) {
    if (!pictures || step.sensitive || !captureActions.has(step.kind)) return;
    clearTimeout(pictureTimer);
    pictureTimer = setTimeout(() => void capture(step.id), 260);
  }

  function page(web: WebContents) {
    if (!recording || paused || stopping || current() !== web || web.isLoadingMainFrame()) return;
    if (lease?.web === web) {
      const url = web.getURL();
      if (lease.documentId && lastPage?.url !== url) visitPage(web);
      return;
    }
    releaseGuest(true);
    const frame = web.mainFrame;
    lease = { web, frame, url: web.getURL(), epoch: ++epoch, sequence: 0, steps: new Map() };
    if (!sendControl(lease, true)) lease = undefined;
  }

  function visitPage(web: WebContents) {
    const url = web.getURL();
    if (lease?.web === web) lease.url = url;
    if (lastPage?.web === web && lastPage.url === url) return;
    const step = append(nextVisit, url, recordingPageTitle(web.getTitle()));
    nextVisit = Action.Navigate;
    lastPage = { web, url };
    if (step) {
      schedulePicture(step);
      publish();
    }
  }

  function flushGuest() {
    const previous = lease;
    if (!previous?.documentId || previous.web !== current()) return Promise.resolve();
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        previous.finish = undefined;
        resolve();
      };
      const timeout = setTimeout(finish, guestDrainTimeout);
      previous.finish = finish;
      if (!sendControl(previous, false)) finish();
    });
  }

  function forgetSteps(ids: Set<number>) {
    for (const step of steps) {
      if (step.captureFor !== undefined && ids.has(step.captureFor)) ids.add(step.id);
      if (step.relatedStep !== undefined && ids.has(step.relatedStep)) ids.add(step.id);
    }
    steps = steps.filter(step => !ids.has(step.id));
    for (const id of ids) images.delete(id);
    for (const row of measured.rows) if (row.step !== undefined && ids.has(row.step)) row.step = undefined;
  }

  function bind(web: WebContents) {
    web.ipc.on(Guest.Capture, (event, input: unknown) => {
      const pending = pictureProof;
      if (!pending || lease !== pending.lease || pending.lease.web !== web || current() !== web ||
          event.senderFrame !== pending.lease.frame || !input || typeof input !== 'object') return;
      const value = input as { requestId?: unknown; epoch?: unknown; documentId?: unknown; safe?: unknown; revision?: unknown };
      if (value.requestId !== pending.id || value.epoch !== pending.lease.epoch || value.documentId !== pending.lease.documentId) return;
      pending.resolve(value.safe === true && Number.isSafeInteger(value.revision) ? Number(value.revision) : undefined);
    });
    web.ipc.on(Guest.Ready, (event, input: unknown) => {
      if (!input || typeof input !== 'object') return;
      const value = input as Partial<BrowserRecordingGuestReady>;
      if (value.active === false && retiring?.web === web && event.senderFrame === retiring.frame &&
          value.epoch === retiring.epoch && value.documentId === retiring.documentId) {
        finishRetiring();
        return;
      }
      if (!lease || lease.web !== web || event.senderFrame !== lease.frame) return;
      if (value.epoch !== lease.epoch || typeof value.documentId !== 'string' || !/^[a-f0-9]{32}$/.test(value.documentId)) return;
      if (value.active === false && value.documentId === lease.documentId) { lease.finish?.(); return; }
      if (value.active !== true || current() !== web || paused || stopping || lease.documentId) return;
      lease.documentId = value.documentId;
      visitPage(web);
    });
    web.ipc.on(Guest.Event, (event, input: unknown) => {
      if (!recording || paused) return;
      const active = lease?.web === web && event.senderFrame === lease.frame && current() === web ? lease : undefined;
      const old = retiring?.web === web && event.senderFrame === retiring.frame ? retiring : undefined;
      if (!active && !old) return;
      const value = parseRecordingGuestEvent(input);
      if (!value) return;
      const source = value.epoch === active?.epoch ? active : value.epoch === old?.epoch ? old : undefined;
      if (!source || value.documentId !== source.documentId || value.sequence <= source.sequence) return;
      const currentGuest = source === active;
      if (!currentGuest && value.action !== Action.Input && value.action !== Action.Scroll && value.action !== Action.Observe) return;
      source.sequence = value.sequence;
      const relatedStep = value.relatedSequence === undefined ? undefined : source.steps.get(value.relatedSequence);
      if (value.action === Action.Observe && !steps.some(step => step.id === relatedStep)) return;
      if (value.action === Action.DoubleClick) {
        const previous = steps.findLast(step => step.kind !== Action.Observe && step.kind !== 'picture');
        if (previous?.kind === Action.Click && previous.target?.selector &&
            previous.target.selector === value.target?.selector && previous.target.frameUrl === value.target?.frameUrl &&
            JSON.stringify(previous.target.scopes) === JSON.stringify(value.target?.scopes) &&
            lastAction?.id === previous.id && performance.now() - lastAction.time < 650) forgetSteps(new Set([previous.id]));
      }
      const step = append(value.action, currentGuest ? web.getURL() : source.url, value.target?.name || value.value || '', {
        ...(value.target && { target: value.target }),
        ...(value.value !== undefined && { value: value.value }),
        ...(value.interaction && { interaction: value.interaction }),
        ...(value.sensitive && { sensitive: value.sensitive }),
        ...(relatedStep !== undefined && { relatedStep }),
      }, currentGuest);
      if (!step) return;
      source.steps.set(value.sequence, step.id);
      if (currentGuest) schedulePicture(step);
      publish();
    });
    web.on('context-menu', (_event, params) => {
      const text = params.selectionText.trim();
      const url = web.getURL();
      if (!recording || paused || stopping || params.isEditable || !text || !address(url) || current() !== web) return;
      const revision = generation;
      Menu.buildFromTemplate([{
        label: zh() ? '将所选文字添加到演示笔记' : 'Add selection to demonstration notes',
        click: () => {
          if (generation === revision && !web.isDestroyed() && current() === web && web.getURL() === url &&
              append('note', url, text)) publish();
        },
      }]).popup({ window: win });
    });
  }

  return {
    bind, page, invalidate, capture, clear,
    selectPage(kind: 'openTab' | 'switchTab') {
      if (!recording || paused || stopping) return;
      lastPage = undefined;
      nextVisit = kind;
    },
    closePage(web: WebContents) {
      if (recording && !paused && !stopping && current() === web &&
          append(Action.CloseTab, web.getURL(), recordingPageTitle(web.getTitle()))) publish();
    },
    isRecording: () => recording,
    isReview: (id: unknown) => recordingId > 0 && id === recordingId && !recording,
    reviewRevision: () => reviewRevision,
    state: () => ({ id: recordingId, recording, paused, steps, pictures, network, requests: measured.rows }),
    begin(details: Electron.OnBeforeRequestListenerDetails) {
      if (network && !paused && !stopping)
        measured.begin(details, lastAction && performance.now() - lastAction.time < 1500 ? lastAction.id : undefined);
    },
    finish(details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails | Electron.OnBeforeRedirectListenerDetails) {
      if (network && !paused) measured.finish(details);
    },
    preview(id: unknown) {
      const image = !recording && typeof id === 'number' && images.get(id);
      return image ? 'data:image/jpeg;base64,' + image.toString('base64') : undefined;
    },
    collect(ids: unknown) {
      if (recording || !Array.isArray(ids) || !ids.length || ids.length > images.size) return;
      const order = [...images.keys()].filter(id => ids.includes(id));
      if (order.length !== ids.length || !order.every((id, index) => id === ids[index])) return;
      return order.map(id => ({ name: 'browser-' + id + '.jpg', bytes: Uint8Array.from(images.get(id)!).buffer }));
    },
    exportSelection(input: unknown) {
      const value = input as Partial<RecordingReviewExport> | null;
      if (recording || typeof value?.title !== 'string' || value.title.length > 160 ||
          (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000)) ||
          !Array.isArray(value.steps) || value.steps.length > steps.length || !Array.isArray(value.requests) ||
          value.requests.length > measured.rows.length) return;
      const edits = new Map<number, RecordingReviewExport['steps'][number]>();
      for (const row of value.steps) {
        if (!row || !Number.isSafeInteger(row.id) || edits.has(row.id) ||
            [row.note, row.value].some(text => text !== undefined && (typeof text !== 'string' || text.length > 2000))) return;
        edits.set(row.id, row);
      }
      const chosen = steps.filter(step => edits.has(step.id));
      const requestIds = new Set(value.requests);
      const requests = measured.rows.filter(row => requestIds.has(row.id));
      if (chosen.length !== edits.size || requests.length !== value.requests.length || (!chosen.length && !requests.length)) return;
      const changed = new Set<number>();
      const output = chosen.map(step => {
        const edit = edits.get(step.id)!;
        const note = edit.note && recordingText(edit.note, 2000);
        if (step.kind !== Action.Input || step.sensitive || edit.value === undefined || edit.value === step.value)
          return { ...step, note };
        changed.add(step.id);
        return { ...step, note, value: recordingText(edit.value, 2000), target: undefined, interaction: undefined };
      });
      return { title: value.title, note: value.note,
        steps: output.filter(step => !changed.has(step.captureFor ?? 0) && !changed.has(step.relatedStep ?? 0)),
        requests: requests.map(row => changed.has(row.step ?? 0) ? { ...row, step: undefined } : row) };
    },
    review(action: unknown) {
      const item = action as { type?: string; id?: number } | null;
      if (action === 'clear') clear();
      else if (item?.type === 'remove' && typeof item.id === 'number') {
        if (steps.some(step => step.id === item.id)) forgetSteps(new Set([item.id]));
        else {
          const requestIndex = measured.rows.findIndex(row => row.id === item.id);
          if (requestIndex < 0) return false;
          measured.rows.splice(requestIndex, 1);
        }
        reviewRevision++;
      } else return false;
      publish();
      return true;
    },
    async act(action: unknown) {
      if (stopping) return false;
      const item = action as { type?: string; pictures?: boolean; network?: boolean };
      if (item?.type === 'start' && !recording && typeof item.pictures === 'boolean' && typeof item.network === 'boolean') {
        invalidate();
        reviewRevision++;
        if (!steps.length && !measured.rows.length) recordingId++;
        recording = true;
        lastPage = undefined;
        nextVisit = 'page';
        pictures = item.pictures;
        network = item.network;
        lifeTimer = setTimeout(() => { stop(); publish(); }, maxRecordingTime);
        const web = current();
        if (web) page(web);
      } else if ((action === 'stop' || (action === 'pause' && !paused)) && recording) {
        stopping = true;
        const expected = ++controlOperation;
        resetPictures();
        await flushGuest();
        if (expected !== controlOperation || !recording) return false;
        if (action === 'stop') stop();
        else {
          invalidate();
          paused = true;
          stopping = false;
        }
      } else if (action === 'resume' && recording && paused) {
        paused = false;
        const web = current();
        if (web) page(web);
      } else return false;
      publish();
      return true;
    },
  };
}
