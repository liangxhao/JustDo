import { useSyncExternalStore } from 'react';
import type { SpeechCatalog, SpeechCatalogAction, SpeechKind } from '@shared/speech/speech.js';

type RecordingRoute = { key: string; deviceId: string; maxSeconds: number };

let catalog: SpeechCatalog | undefined;
let recording: RecordingRoute | undefined;
let playback: string | undefined;
let loadStatus: 'loading' | 'failed' | 'ready' = 'loading';
let revision = 0;
let published = 0;
let readRequest: Promise<SpeechCatalog> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notify() {
  listeners.forEach(listener => listener());
}

function getCatalog() {
  return catalog;
}

function getLoadStatus() {
  return loadStatus;
}

export function useSpeechCatalog() {
  return useSyncExternalStore(subscribe, getCatalog);
}

export function useSpeechRecording() {
  return useSyncExternalStore(subscribe, () => recording);
}

export function useSpeechPlayback() {
  return useSyncExternalStore(subscribe, () => playback);
}

function routeKey(next: SpeechCatalog, kind: SpeechKind, options?: readonly (string | number)[]) {
  const service = next.settings[kind];
  if (!service) return;
  const { providerId, modelId } = next.routing[kind];
  return JSON.stringify([providerId, modelId, service.baseURL, service.model, service.voice, service.hasKey, options]);
}

function publishCatalog(next: SpeechCatalog) {
  const { inputDeviceId: deviceId, maxRecordingSeconds: maxSeconds, inputLanguage } = next.routing;
  const key = routeKey(next, 'input', [deviceId, maxSeconds, inputLanguage]);
  if (recording?.key !== key) recording = key ? { key, deviceId, maxSeconds } : undefined;
  playback = routeKey(next, 'output');
  catalog = next;
  loadStatus = 'ready';
  notify();
}

export function useSpeechCatalogLoadStatus() {
  return useSyncExternalStore(subscribe, getLoadStatus);
}

async function requestCatalog(action?: SpeechCatalogAction) {
  const request = ++revision;
  if (!catalog && loadStatus !== 'loading') {
    loadStatus = 'loading';
    notify();
  }
  try {
    const result = await window.harness.speech.catalog(action);
    if (request > published) {
      published = request;
      publishCatalog(result);
    }
    return result;
  } catch (error) {
    if (!catalog && request === revision) {
      loadStatus = 'failed';
      notify();
    }
    throw error;
  }
}

export function updateSpeechCatalog(action?: SpeechCatalogAction) {
  if (action) return requestCatalog(action);
  readRequest ??= requestCatalog().finally(() => { readRequest = undefined; });
  return readRequest;
}

void updateSpeechCatalog().catch(() => {});
