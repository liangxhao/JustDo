import { useSyncExternalStore } from 'react';
import type { SpeechCatalog, SpeechCatalogAction } from '../speech.js';

let catalog: SpeechCatalog | undefined;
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
      catalog = result;
      loadStatus = 'ready';
      notify();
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
