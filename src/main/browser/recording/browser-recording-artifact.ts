import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import { demoLimit, type BrowserExchange, type BrowserStep } from '../../../shared/browser/browser.js';
import type { BrowserRecordingTarget } from '../../../shared/browser/browser-recording-guest.js';
import { parseElementDetails, parseInteraction, RecordingDetailLimits } from '../../../shared/browser/recording-details.js';
import { sanitizeRecordingLocation, sanitizeRecordingText } from '../../../shared/browser/recording-privacy.js';
import type { createBrowserWorkspaceFiles } from '../agent/browser-workspace-files.js';

function stepTarget(target: BrowserRecordingTarget | undefined, sensitive: boolean) {
  if (!target) return;
  const tag = sanitizeRecordingText(target.tag, 40);
  if (sensitive) return { tag };
  const selector = sanitizeRecordingText(target.selector, RecordingDetailLimits.selector);
  return {
    ...parseElementDetails(target), tag, role: sanitizeRecordingText(target.role, 40), name: sanitizeRecordingText(target.name, 160),
    ...(selector === target.selector && selector && { selector }),
    ...(target.html && { html: sanitizeRecordingText(target.html, RecordingDetailLimits.html) }),
    ...(target.frameUrl && { frameUrl: sanitizeRecordingLocation(target.frameUrl) }),
  };
}

function selectStep(step: BrowserStep, selected: ReadonlySet<number>) {
  const sensitive = step.sensitive === true;
  return {
    id: step.id,
    kind: step.kind,
    address: sanitizeRecordingLocation(step.address),
    text: sensitive ? '' : sanitizeRecordingText(step.text, 400),
    ...(step.note && { note: sanitizeRecordingText(step.note, 2000) }),
    ...(sensitive && { sensitive }),
    target: stepTarget(step.target, sensitive),
    ...(!sensitive && step.value !== undefined && { value: sanitizeRecordingText(step.value, 2000) }),
    ...(!sensitive && step.interaction && { interaction: parseInteraction(step.interaction) }),
    ...(step.captureFor !== undefined && selected.has(step.captureFor) && { captureFor: step.captureFor }),
    ...(step.relatedStep !== undefined && selected.has(step.relatedStep) && { relatedStep: step.relatedStep }),
  };
}

function selectRequest(row: BrowserExchange, selected: ReadonlySet<number>) {
  const address = row.address?.split(/[?#]/u, 1)[0];
  return {
    id: row.id, site: row.site, method: row.method, status: row.status, milliseconds: row.milliseconds,
    ...(row.step !== undefined && selected.has(row.step) && { step: row.step }),
    ...(address && { address: sanitizeRecordingLocation(address) }),
    resource: row.resource, outcome: row.outcome, failure: row.failure, crossOrigin: row.crossOrigin,
  };
}

/** Publish only the user's reviewed recording subset using the current workspace write lease. */
export async function publishBrowserRecording(
  workspace: Pick<ReturnType<typeof createBrowserWorkspaceFiles>, 'prepareOutput'>,
  recording: { title: string; note?: string; steps: readonly BrowserStep[]; requests: readonly BrowserExchange[] },
): Promise<string> {
  if (recording.steps.length > demoLimit.steps || recording.requests.length > demoLimit.requests)
    throw new Error('The browser recording exceeds the workspace export limits.');
  const selected = new Set(recording.steps.map(step => step.id));
  const text = JSON.stringify({
    version: 1,
    title: sanitizeRecordingText(recording.title, 160),
    ...(recording.note && { note: sanitizeRecordingText(recording.note, 2000) }),
    steps: recording.steps.map(step => selectStep(step, selected)),
    requests: recording.requests.map(row => selectRequest(row, selected)),
  }) + '\n';
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('The browser recording export is too large.');

  const filename = 'rec-' + randomUUID() + '.json';
  const output = workspace.prepareOutput('.agent-tasks/browser-recordings/' + filename, filename);
  const stage = output.stage();
  try {
    await writeFile(stage.file, text, { encoding: 'utf8', flag: 'wx' });
    stage.publish();
    return output.path;
  } finally {
    stage.dispose();
  }
}
