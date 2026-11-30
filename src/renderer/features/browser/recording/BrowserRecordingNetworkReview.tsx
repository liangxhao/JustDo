import { ChevronDownIcon, GlobeAltIcon, TrashIcon } from '@heroicons/react/24/outline';
import type { BrowserRecordingDraft } from '@shared/browser/browserRecording';
import {
  BROWSER_RECORDING_FILE_PAGE_SIZE,
  type RecordingFileArtifact,
  type RecordingFileBodyDirection,
  type RecordingFileRequest,
  type RecordingFilesReply,
} from '@shared/browser/browserRecordingFiles';
import {
  isRecordingNetworkEntrySelected,
  recordingNetworkAddressText,
  type RecordingNetworkCapture,
  RecordingNetworkCoverage,
  type RecordingNetworkCoverageIssue,
  RecordingNetworkGroup,
  RecordingNetworkOutcome,
} from '@shared/browser/browserRecordingNetwork';
import { useEffect, useMemo, useState } from 'react';

import { i18nService } from '@/services/i18n';

import {
  recordingFileStepCount,
  recordingNetworkCaptureForReview,
  recordingNetworkReviewSummary,
} from './browserRecordingNetworkReviewState';

const networkOutcomes = {
  [RecordingNetworkOutcome.Failed]: 'recordingNetworkFailed',
  [RecordingNetworkOutcome.Canceled]: 'recordingNetworkCanceled',
  [RecordingNetworkOutcome.Redirected]: 'recordingNetworkRedirected',
  [RecordingNetworkOutcome.Unfinished]: 'recordingNetworkUnfinished',
} as const;
const importantCoverageLabels: Partial<Record<RecordingNetworkCoverageIssue, string>> = {
  [RecordingNetworkCoverage.Unavailable]: 'recordingNetworkUnavailable',
  [RecordingNetworkCoverage.Detached]: 'recordingNetworkDetached',
  [RecordingNetworkCoverage.Limit]: 'recordingNetworkLimit',
  [RecordingNetworkCoverage.Transfer]: 'recordingNetworkTransfer',
};
const networkFailures: Partial<Record<string, string>> = {
  dns: 'recordingNetworkDnsFailure',
  tls: 'recordingNetworkTlsFailure',
  timeout: 'recordingNetworkTimeoutFailure',
  blocked: 'recordingNetworkBlockedFailure',
  cors: 'recordingNetworkCorsFailure',
};
const bodyLabels = {
  empty: 'recordingNetworkBodyEmpty',
  unavailable: 'recordingNetworkBodyUnavailable',
  'too-large': 'recordingNetworkBodyTooLarge',
  unsupported: 'recordingNetworkBodyUnsupported',
  budget: 'recordingNetworkBodyBudget',
} as const;
const t = (key: string) => i18nService.t(key);

function numberLabel(value: number): string {
  return value.toLocaleString(i18nService.getLanguage());
}

function NetworkBody({
  sessionId,
  recordingId,
  revision,
  requestId,
}: {
  sessionId: string;
  recordingId: string;
  revision?: string;
  requestId: string;
}) {
  const [direction, setDirection] = useState<RecordingFileBodyDirection>('response');
  const [result, setResult] = useState<RecordingFilesReply>();
  useEffect(() => {
    let current = true;
    const read = async () => {
      const reply = await window.electron?.browser
        ?.recordingFiles?.({
          action: 'body',
          sessionId,
          recordingId,
          revision,
          requestId,
          direction,
        })
        .catch(() => undefined);
      if (current) setResult(reply ?? { status: 'unavailable' });
    };
    void read();
    return () => {
      current = false;
    };
  }, [sessionId, recordingId, revision, requestId, direction]);
  const body = result?.status === 'body' ? result.body : undefined;
  return (
    <div className="recording-network-body-preview">
      <div
        className="recording-network-body-tabs"
        role="group"
        aria-label={t('recordingNetworkBody')}
      >
        {(['request', 'response'] as const).map(side => (
          <button
            key={side}
            type="button"
            className="recording-button"
            aria-pressed={direction === side}
            onClick={() => {
              if (direction === side) return;
              setResult(undefined);
              setDirection(side);
            }}
          >
            {t(side === 'request' ? 'recordingNetworkRequestBody' : 'recordingNetworkResponseBody')}
          </button>
        ))}
      </div>
      {body?.state === 'saved' ? (
        <pre>
          <code>{body.text}</code>
        </pre>
      ) : (
        <p className="recording-muted" role="status">
          {t(
            body
              ? bodyLabels[body.state]
              : result
                ? 'recordingNetworkBodyUnavailable'
                : 'recordingFileLoading',
          )}
        </p>
      )}
    </div>
  );
}

type ReviewData = RecordingNetworkCapture | RecordingFileArtifact;
const DEFAULT_SELECTION: RecordingNetworkCapture = { entries: [], coverage: [], omittedCount: 0 };
type ReviewSource = {
  draft: BrowserRecordingDraft;
  artifact?: RecordingFileArtifact;
  onChange?: (draft: BrowserRecordingDraft) => void;
  activeBodyId?: string;
  toggleBody?: (requestId: string) => void;
};

function changeSource({ draft, onChange }: ReviewSource, data: ReviewData) {
  onChange?.(
    'entries' in data ? { ...draft, capturedNetwork: data } : { ...draft, recordingArtifact: data },
  );
}

function selected(source: ReviewData, entry: RecordingFileRequest) {
  if ('entries' in source) return isRecordingNetworkEntrySelected(source, entry);
  return (
    source.selections?.[entry.id] ??
    entry.selectedByDefault ??
    isRecordingNetworkEntrySelected(DEFAULT_SELECTION, entry)
  );
}

function isIncluded(source: ReviewData) {
  return 'entries' in source ? source.include === true : source.include !== false;
}

function NetworkRequest({
  entry,
  source,
  data,
  pageLabel,
  other,
}: {
  entry: RecordingFileRequest;
  source: ReviewSource;
  data: ReviewData;
  pageLabel?: string;
  other?: boolean;
}) {
  const { draft, artifact, onChange } = source;
  const showBody = source.activeBodyId === entry.id;
  const address = recordingNetworkAddressText(entry, t('recordingNetworkCredentialHidden'));
  const enabled = Boolean(onChange) && isIncluded(data);
  const include = selected(data, entry);
  const canChangeAddress = enabled && include && Boolean(entry.path || entry.search);
  const context = [
    other
      ? t(
          entry.group === RecordingNetworkGroup.Load
            ? 'recordingNetworkLoad'
            : 'recordingNetworkUnassigned',
        )
      : undefined,
    entry.loadSequence !== undefined
      ? t('recordingNetworkLoadNumber').replace('{number}', String(entry.loadSequence))
      : undefined,
    pageLabel,
    ...(entry.urlLimited ? [t('recordingNetworkAddressLimited')] : []),
  ]
    .filter(Boolean)
    .join(' · ');
  const outcomeKind = entry.outcome;
  const complete = outcomeKind === RecordingNetworkOutcome.Complete;
  const failed = outcomeKind === RecordingNetworkOutcome.Failed || (entry.status ?? 0) >= 400;
  const status =
    entry.status !== undefined && (!complete || failed || showBody)
      ? `HTTP ${entry.status}`
      : undefined;
  const outcome =
    outcomeKind === RecordingNetworkOutcome.Complete ||
    (outcomeKind === RecordingNetworkOutcome.Redirected && status)
      ? undefined
      : t((entry.failure && networkFailures[entry.failure]) || networkOutcomes[outcomeKind]);
  const result = [status, outcome].filter(Boolean).join(' · ');
  return (
    <li className="recording-network-request">
      {enabled && (
        <input
          type="checkbox"
          aria-label={t('recordingNetworkIncludeEntry')
            .replace('{method}', entry.method)
            .replace('{address}', address)}
          checked={include}
          onChange={event =>
            changeSource(source, {
              ...data,
              selections: { ...data.selections, [entry.id]: event.target.checked },
            })
          }
        />
      )}
      <div className="recording-network-request-content">
        <div className="recording-network-request-heading">
          <code className="recording-network-method">{entry.method}</code>
          <code className="recording-network-address" title={address}>
            {address}
          </code>
        </div>
        {(context || result || canChangeAddress || artifact) && (
          <div className="recording-network-request-meta">
            {(context || result) && (
              <small className="recording-network-context">
                {context}
                {context && result && ' · '}
                {result && <span data-failed={failed}>{result}</span>}
              </small>
            )}
            {canChangeAddress && (
              <select
                className="recording-network-address-mode"
                aria-label={t('recordingNetworkAddressMode')}
                value={data.addressModes?.[entry.id] ?? ''}
                onChange={event => {
                  const value = event.currentTarget.value;
                  const addressModes = { ...data.addressModes };
                  if (value === 'without-query' || value === 'origin')
                    addressModes[entry.id] = value;
                  else delete addressModes[entry.id];
                  changeSource(source, { ...data, addressModes });
                }}
              >
                <option value="">{t('recordingNetworkFullAddress')}</option>
                {entry.search && (
                  <option value="without-query">{t('recordingNetworkWithoutQuery')}</option>
                )}
                <option value="origin">{t('recordingNetworkOnlyOrigin')}</option>
              </select>
            )}
            {artifact && (
              <button
                type="button"
                className="recording-network-detail-button"
                aria-label={
                  t(showBody ? 'recordingNetworkHideBody' : 'recordingNetworkViewBody') +
                  ' ' +
                  address
                }
                aria-expanded={showBody}
                onClick={() => source.toggleBody?.(entry.id)}
              >
                {t(showBody ? 'recordingNetworkHideBody' : 'recordingNetworkViewBody')}
              </button>
            )}
          </div>
        )}
        {showBody && artifact && (
          <NetworkBody
            sessionId={draft.recordingRef ? draft.sessionId : artifact.fileSessionId ?? draft.sessionId}
            recordingId={artifact.recordingId}
            revision={draft.recordingRef?.revision}
            requestId={entry.id}
          />
        )}
      </div>
      {'entries' in data && onChange && (
        <button
          type="button"
          className="recording-icon-button recording-network-delete"
          aria-label={t('recordingNetworkDelete')}
          title={t('recordingNetworkDelete')}
          onClick={() => {
            const selections = { ...data.selections };
            const addressModes = { ...data.addressModes };
            delete selections[entry.id];
            delete addressModes[entry.id];
            changeSource(source, {
              ...data,
              entries: data.entries.filter(item => item.id !== entry.id),
              selections,
              addressModes,
            });
          }}
        >
          <TrashIcon aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

export function BrowserRecordingNetworkControls({ draft, artifact, onChange }: ReviewSource) {
  const capture = recordingNetworkCaptureForReview(draft);
  const data = artifact ?? capture;
  if (!data) return null;
  const count = artifact?.requestCount ?? capture?.entries.length ?? 0;
  const included = isIncluded(data);
  const coverageLabels = [...new Set(capture?.coverage)]
    .filter(issue => issue !== RecordingNetworkCoverage.Limit || !capture?.omittedCount)
    .map(issue => importantCoverageLabels[issue])
    .filter(label => label !== undefined);
  const hasSpecificNotice = coverageLabels.length > 0 || Boolean(capture?.omittedCount);
  const showPartial =
    !hasSpecificNotice &&
    (artifact?.partial ||
      draft.network?.partial ||
      capture?.coverage.includes(RecordingNetworkCoverage.LateStart) ||
      capture?.coverage.includes(RecordingNetworkCoverage.Unattributed));
  return (
    <div className="recording-network-controls">
      {onChange && count > 0 && (
        <label className="recording-network-toggle">
          <input
            type="checkbox"
            checked={included}
            onChange={event =>
              changeSource(
                { draft, artifact, onChange },
                { ...data, include: event.target.checked },
              )
            }
          />
          {t('recordingNetworkInclude')}
        </label>
      )}
      {!artifact && count > 0 && (
        <p className="recording-network-note">
          {recordingNetworkReviewSummary(
            count,
            included && capture
              ? capture.entries.filter(entry => selected(capture, entry)).length
              : 0,
          )}
        </p>
      )}
      {(showPartial || hasSpecificNotice) && (
        <ul className="recording-network-notices">
          {showPartial && <li>{t('recordingNetworkPartial')}</li>}
          {coverageLabels.map(label => (
            <li key={label}>{t(label)}</li>
          ))}
          {Boolean(capture?.omittedCount) && (
            <li>
              {t('recordingNetworkCaptureOmitted').replace(
                '{count}',
                numberLabel(capture!.omittedCount),
              )}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function FileNetworkRows({
  source,
  artifact,
  stepId,
  pageLabels,
}: {
  source: ReviewSource;
  artifact: RecordingFileArtifact;
  stepId?: string;
  pageLabels: ReadonlyMap<string, string>;
}) {
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<RecordingFilesReply>();
  const { recordingRef } = source.draft;
  const sessionId = recordingRef ? source.draft.sessionId : artifact.fileSessionId ?? source.draft.sessionId;
  const { recordingId, detachedStepIds } = artifact;
  useEffect(() => {
    let current = true;
    const read = async () => {
      const reply = await window.electron?.browser
        ?.recordingFiles?.({
          action: 'list',
          sessionId,
          recordingId,
          revision: recordingRef?.revision,
          stepId,
          detachedStepIds,
          offset,
        })
        .catch(() => undefined);
      if (current) setResult(reply ?? { status: 'unavailable' });
    };
    void read();
    return () => {
      current = false;
    };
  }, [sessionId, recordingId, recordingRef?.revision, stepId, detachedStepIds, offset]);
  function showOffset(next: number) {
    setResult(undefined);
    setOffset(next);
  }
  if (result?.status !== 'listed')
    return (
      <p role="status" className="recording-muted">
        {t(result ? 'recordingFileUnavailable' : 'recordingFileLoading')}
      </p>
    );
  const nextOffset = result.nextOffset;
  return (
    <>
      {result.rows.length > 0 ? (
        <ul className="recording-network-list">
          {result.rows.map(entry => (
            <NetworkRequest
              key={entry.id}
              entry={entry}
              source={source}
              data={artifact}
              pageLabel={stepId ? undefined : pageLabels.get(entry.pageId)}
              other={!stepId}
            />
          ))}
        </ul>
      ) : (
        <p className="recording-muted">{t('recordingNetworkEmpty')}</p>
      )}
      {(offset > 0 || nextOffset !== undefined) && (
        <div className="recording-network-pagination">
          {offset > 0 && (
            <button
              type="button"
              className="recording-button"
              onClick={() => showOffset(Math.max(0, offset - BROWSER_RECORDING_FILE_PAGE_SIZE))}
            >
              {t('recordingNetworkPreviousPage')}
            </button>
          )}
          {nextOffset !== undefined && (
            <button
              type="button"
              className="recording-button"
              onClick={() => showOffset(nextOffset)}
            >
              {t('recordingNetworkNextPage')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function BrowserRecordingNetworkReview({
  draft,
  artifact,
  stepId,
  pageLoad,
  pageLabels,
  onChange,
  activeBodyId,
  toggleBody,
}: ReviewSource & {
  stepId?: string;
  pageLoad?: boolean;
  pageLabels: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [localPage, setLocalPage] = useState(BROWSER_RECORDING_FILE_PAGE_SIZE);
  const capture = useMemo(() => recordingNetworkCaptureForReview(draft), [draft]);
  const entries =
    capture?.entries.filter(entry =>
      stepId
        ? entry.stepId === stepId
        : !entry.stepId || !draft.steps.some(step => step.id === entry.stepId),
    ) ?? [];
  const count = artifact
    ? stepId
      ? artifact.detachedStepIds?.includes(stepId)
        ? 0
        : recordingFileStepCount(artifact, stepId)
      : artifact.otherCount +
        (artifact.detachedStepIds ?? []).reduce(
          (total, id) => total + recordingFileStepCount(artifact, id),
          0,
        )
    : entries.length;
  if (!count) return null;
  const source = { draft, artifact, onChange, activeBodyId, toggleBody };
  const allSelected = Boolean(capture && entries.every(entry => selected(capture, entry)));
  return (
    <details
      className="recording-network recording-network-disclosure"
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>
        <GlobeAltIcon aria-hidden="true" />
        <strong>{t(stepId ? 'recordingNetwork' : 'recordingNetworkOther')}</strong>
        <span>
          {t('recordingNetworkCount').replace('{count}', numberLabel(count))}
          {stepId && ' · ' + t(pageLoad ? 'recordingNetworkLoad' : 'recordingNetworkAction')}
        </span>
        <ChevronDownIcon className="recording-network-chevron" aria-hidden="true" />
      </summary>
      <div className="recording-network-body">
        {artifact
          ? open && (
              <FileNetworkRows
                key={JSON.stringify([
                  artifact.recordingId,
                  draft.recordingRef?.revision,
                  artifact.detachedStepIds,
                ])}
                source={source}
                artifact={artifact}
                stepId={stepId}
                pageLabels={pageLabels}
              />
            )
          : capture && (
              <>
                {onChange && isIncluded(capture) && (
                  <button
                    type="button"
                    className="recording-button"
                    onClick={() =>
                      changeSource(source, {
                        ...capture,
                        selections: {
                          ...capture.selections,
                          ...Object.fromEntries(entries.map(entry => [entry.id, !allSelected])),
                        },
                      })
                    }
                  >
                    {t(
                      allSelected ? 'recordingNetworkExcludeGroup' : 'recordingNetworkIncludeGroup',
                    )}
                  </button>
                )}
                <ul className="recording-network-list">
                  {entries.slice(0, localPage).map(entry => (
                    <NetworkRequest
                      key={entry.id}
                      entry={entry}
                      source={source}
                      data={capture}
                      pageLabel={stepId ? undefined : pageLabels.get(entry.pageId)}
                      other={!stepId}
                    />
                  ))}
                </ul>
                {entries.length > localPage && (
                  <button
                    type="button"
                    className="recording-button"
                    onClick={() => setLocalPage(page => page + BROWSER_RECORDING_FILE_PAGE_SIZE)}
                  >
                    {t('recordingNetworkMore').replace(
                      '{count}',
                      numberLabel(entries.length - localPage),
                    )}
                  </button>
                )}
              </>
            )}
      </div>
    </details>
  );
}
