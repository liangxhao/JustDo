import './SessionSummaryPanel.css';

import { LinkIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { SubagentReadFailure } from '@shared/cowork/subagentDetails';
import type { ProgressCard } from '@shared/openclaw/progressCard';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type {
  SessionSummaryResources,
  SummaryResource,
} from '@/libs/openclaw-chat/model/timeline/session-summary-resources';
import { i18nService } from '@/services/i18n';
import { isDomHTMLElement, isDomNode, OwnerDocumentContext, useOwnerDocument } from '@/shared/dom/ownerDocument';
import { readSurfaceOcclusion } from '@/shared/dom/surfaceOcclusion';

import SessionProgressCard, { type ProgressCardRunState } from '../../status/SessionProgressCard';
import SubagentIcon from '../../subagents/SubagentIcon';
import { subagentReadMessage } from '../../subagents/subagentReadMessage';
import type { Subtask } from '../../subagents/subtaskPresentation';
import { isActiveSubtask } from '../../subagents/subtaskPresentation';
import type { SummaryResourceListKind } from '../tabs/displayTabIds';
import { SessionSummaryResourceIcon } from './SessionSummaryResourceList';
import { useSummaryPresentation } from './useSummaryPresentation';

export function summarySubagentCounts(tasks: readonly Subtask[]) {
  return {
    running: tasks.filter(task => isActiveSubtask(task.status)).length,
    completed: tasks.filter(task => task.status === 'done').length,
    failed: tasks.filter(task => ['failed', 'killed', 'timeout', 'blocked'].includes(task.status))
      .length,
  };
}

interface Props {
  sessionId: string;
  visible: boolean;
  anchorRef: RefObject<HTMLElement>;
  objective?: string;
  progress?: {
    card: ProgressCard;
    runState: ProgressCardRunState;
    onRefresh: () => Promise<boolean>;
  };
  tasks: readonly Subtask[];
  subtaskReadError?: SubagentReadFailure;
  resources: SessionSummaryResources | null;
  pluginEntries?: React.ReactNode;
  onClose: () => void;
  onOpenSubagents: () => void;
  onOpenResource: (resource: SummaryResource) => void;
  onOpenResourceList: (kind: SummaryResourceListKind) => void;
}

const rowClass =
  'session-summary-panel__action flex w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
const expandedWorkspace = '.cowork-display-panel[data-workspace-fullscreen="true"][aria-hidden="false"]';

function ResourceRows({
  items,
  onOpen,
  onViewAll,
}: {
  items: SummaryResource[];
  onOpen: Props['onOpenResource'];
  onViewAll: () => void;
}) {
  return (
    <>
      {items.slice(0, 3).map(item => (
        <button
          key={item.id}
          type="button"
          className={`${rowClass} py-1.5 text-[13px] leading-[18px]`}
          title={item.title}
          onClick={() => onOpen(item)}
        >
          <SessionSummaryResourceIcon resource={item} />
          <span className="min-w-0 flex-1 truncate">
            {item.title || i18nService.t('coworkSummaryAttachment')}
          </span>
        </button>
      ))}
      {items.length > 3 && (
        <button
          type="button"
          className="session-summary-panel__action mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={onViewAll}
        >
          <LinkIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
          {i18nService.t('coworkSummaryViewAll')}
        </button>
      )}
    </>
  );
}

export default function SessionSummaryPanel(props: Props) {
  const { visible, anchorRef, onClose } = props;
  const ownerDocument = useOwnerDocument();
  const workspace = ownerDocument.defaultView?.electron?.workspaceWindow;
  const panelRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inlineHost = useRef<HTMLDivElement | null>(null);
  const content = useMemo(() => {
    const element = ownerDocument.createElement('div');
    element.style.display = 'contents';
    return element;
  }, [ownerDocument]);
  const beforeMove = useRef<{ focus?: HTMLElement; scrollTop: number } | undefined>(undefined);
  const moveContent = useCallback((host: HTMLElement) => {
    if (content.parentElement === host) return;
    const source = content.ownerDocument;
    const active = source.hasFocus() ? source.activeElement : null;
    if (bodyRef.current) {
      beforeMove.current = {
        focus: isDomHTMLElement(active) && content.contains(active) ? active : undefined,
        scrollTop: bodyRef.current.scrollTop,
      };
    }
    host.append(content);
  }, [content]);
  const setInlineHost = useCallback((host: HTMLDivElement | null) => {
    inlineHost.current = host;
    if (host) moveContent(host);
    else beforeMove.current = undefined;
  }, [moveContent]);
  const { native, pending, expanded } = useSummaryPresentation(
    ownerDocument,
    props.sessionId,
    visible,
    inlineHost,
    moveContent,
  );
  const placementRef = useRef<HTMLSpanElement>(null);
  const inlineSize = useRef<{ width: number; height: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [limits, setLimits] = useState<{ maxWidth: number; maxHeight: number } | null>(null);
  const resizeStart = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const panel = panelRef.current;
    const placement = placementRef.current ?? panel;
    const view = ownerDocument.defaultView;
    if (!placement || !panel || !view) return;
    const restoreContent = () => {
      const previous = beforeMove.current;
      if (!previous) return;
      const hasViewport = !native || native.layer.ownerDocument.documentElement.clientHeight > 0;
      const body = bodyRef.current;
      // The carrier can acquire its viewport before copied styles establish a scroll area.
      const hasScrollArea = body && hasViewport && (previous.scrollTop === 0 || body.scrollHeight > body.clientHeight);
      beforeMove.current = hasScrollArea ? undefined : { scrollTop: previous.scrollTop };
      if (hasScrollArea) body.scrollTop = previous.scrollTop;
      if (previous.focus?.isConnected) {
        previous.focus.focus({ preventScroll: true });
        if (native) native.surface.focusPopup();
        else workspace?.focusMain();
      }
    };
    const clearPendingFocus = () => {
      if (beforeMove.current?.focus) {
        beforeMove.current = { scrollTop: beforeMove.current.scrollTop };
      }
    };
    const updateLimits = () => {
      const bounds = placement.getBoundingClientRect();
      const next = {
        maxWidth: Math.max(0, bounds.right - 16),
        maxHeight: Math.max(0, ownerDocument.documentElement.clientHeight - bounds.top - 16),
      };
      setLimits(current =>
        current?.maxWidth === next.maxWidth && current.maxHeight === next.maxHeight
          ? current
          : next,
      );
      const panelBounds = panel.getBoundingClientRect();
      const expandedSurface = expanded || ownerDocument.querySelector(expandedWorkspace);
      if (!native) {
        if (panelBounds.width > 0 && panelBounds.height > 0) inlineSize.current = panelBounds;
        if (expandedSurface) clearPendingFocus();
        else restoreContent();
        return;
      }
      if (
        expandedSurface || !placement.getClientRects().length ||
        next.maxWidth < 1 || next.maxHeight < 1
      ) {
        clearPendingFocus();
        native.surface.hide();
        return;
      }
      // Bootstrap from the inline panel when the native view has no viewport yet.
      const measured = panelBounds.width > 0 && panelBounds.height > 0
        ? panelBounds
        : inlineSize.current;
      if (!measured) return;
      const width = Math.min(measured.width, next.maxWidth);
      const height = Math.min(measured.height, next.maxHeight);
      const rect = new DOMRect(bounds.right - width, bounds.top, width, height);
      if (readSurfaceOcclusion(rect, ownerDocument).occluded) {
        clearPendingFocus();
        native.surface.hide();
        return;
      }
      const clip = { x: rect.x, y: rect.y, width, height };
      native.surface.present(placement, { ...clip, clip, visible: true, occluded: false });
      restoreContent();
    };
    updateLimits();
    const observer = view.ResizeObserver ? new view.ResizeObserver(updateLimits) : null;
    for (let ancestor = placement.parentElement; ancestor; ancestor = ancestor.parentElement) {
      observer?.observe(ancestor);
    }
    const nativeView = native?.layer.ownerDocument.defaultView;
    const panelObserver = nativeView && new nativeView.ResizeObserver(updateLimits);
    panelObserver?.observe(panel);
    nativeView?.addEventListener('resize', updateLimits);
    let frame: number | undefined;
    const schedule = () => {
      frame ??= view.requestAnimationFrame(() => {
        frame = undefined;
        updateLimits();
      });
    };
    const mutation = native && new view.MutationObserver(schedule);
    mutation?.observe(ownerDocument.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'style', 'class', 'hidden', 'open', 'aria-hidden', 'data-workspace-fullscreen',
        'data-workspace-overlay', 'data-workspace-occlusion',
      ],
    });
    view.addEventListener('resize', updateLimits);
    if (native) ownerDocument.addEventListener('scroll', schedule, true);
    return () => {
      observer?.disconnect();
      panelObserver?.disconnect();
      nativeView?.removeEventListener('resize', updateLimits);
      mutation?.disconnect();
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      view.removeEventListener('resize', updateLimits);
      if (native) ownerDocument.removeEventListener('scroll', schedule, true);
    };
  }, [visible, ownerDocument, native, expanded, workspace]);
  const resizePanel = (width: number, height: number) => {
    const placement = placementRef.current ?? panelRef.current;
    if (!placement) return;
    const bounds = placement.getBoundingClientRect();
    const viewport = ownerDocument.documentElement;
    const maxWidth = Math.max(0, bounds.right - 16);
    const maxHeight = Math.max(0, viewport.clientHeight - bounds.top - 16);
    setSize({
      width: Math.min(maxWidth, Math.max(280, width)),
      height: Math.min(maxHeight, Math.max(160, height)),
    });
  };
  const counts = summarySubagentCounts(props.tasks);
  const subagentStatuses = [
    { count: counts.running, key: 'coworkSummaryRunning', className: 'text-primary' },
    { count: counts.completed, key: 'coworkSummaryCompleted', className: '' },
    {
      count: counts.failed,
      key: 'coworkSummaryFailed',
      className: 'text-red-600 dark:text-red-400',
    },
  ].map(status => ({
    ...status,
    label: i18nService.t(status.key).replace('{count}', String(status.count)),
  }));
  const subagentsLabel = props.subtaskReadError
    ? subagentReadMessage(props.subtaskReadError)
    : subagentStatuses.map(status => status.label).join(' ');
  const visibleSubagentStatuses = subagentStatuses.some(status => status.count > 0)
    ? subagentStatuses.filter(status => status.count > 0)
    : subagentStatuses;
  const closeAndRestoreFocus = useCallback(() => {
    if (native?.surface.visible) workspace?.focusMain();
    onClose();
    anchorRef.current?.focus();
  }, [anchorRef, native, onClose, workspace]);
  useEffect(() => {
    if (!visible) return;
    const onPointer = (event: PointerEvent) => {
      if (!isDomNode(event.target)) return;
      if (panelRef.current?.contains(event.target) || anchorRef.current?.contains(event.target))
        return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || expanded ||
        ownerDocument.querySelector(expandedWorkspace) || (native && !native.surface.visible)) return;
      event.preventDefault();
      closeAndRestoreFocus();
    };
    ownerDocument.addEventListener('pointerdown', onPointer);
    ownerDocument.addEventListener('keydown', onKey);
    const stopPointerDown = native && workspace?.onSurfacePointerDown?.(onClose);
    const anchor = anchorRef.current;
    const onAnchorKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Tab' || event.shiftKey || event.defaultPrevented || expanded ||
        ownerDocument.querySelector(expandedWorkspace) || !native?.surface.visible
      ) return;
      const button = panelRef.current?.querySelector('button');
      if (!button) return;
      event.preventDefault();
      button.focus();
      native.surface.focusPopup();
    };
    if (native) anchor?.addEventListener('keydown', onAnchorKey);
    return () => {
      stopPointerDown?.();
      anchor?.removeEventListener('keydown', onAnchorKey);
      ownerDocument.removeEventListener('pointerdown', onPointer);
      ownerDocument.removeEventListener('keydown', onKey);
    };
  }, [visible, anchorRef, native, expanded, onClose, ownerDocument, closeAndRestoreFocus, workspace]);
  if (!visible) return null;
  const heading = (key: string) => (
    <h3 className="px-2 pb-1 text-xs font-medium text-secondary">{i18nService.t(key)}</h3>
  );
  const placementClass = native
    ? 'relative'
    : 'absolute right-0 top-full z-[90] mt-2 max-h-[calc(100dvh-5rem)] max-w-[calc(100vw-2rem)] shadow-popover dark:shadow-[0_16px_48px_rgba(0,0,0,0.4)]';
  const panel = (
    <aside
      ref={panelRef}
      id="cowork-session-summary"
      role="dialog"
      aria-label={i18nService.t('coworkSummaryTitle')}
      data-workspace-occlusion={workspace?.prepareSurface && !native && !pending && !expanded ? 'true' : undefined}
      aria-hidden={!native && expanded ? true : undefined}
      style={{ ...(size ? { width: size.width, height: size.height } : {}), ...limits }}
      className={`session-summary-panel ${placementClass} ${!native && expanded ? 'invisible' : ''} flex ${props.progress?.card.markdown?.trim() ? 'w-[26rem]' : 'w-80'} flex-col overflow-hidden rounded-xl border border-border`}
    >
      <div className="session-summary-panel__header flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">
          {i18nService.t('coworkSummaryTitle')}
        </h2>
        <button
          type="button"
          aria-label={i18nService.t('close')}
          className="session-summary-panel__action flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={native ? closeAndRestoreFocus : onClose}
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      <div ref={bodyRef} className="session-summary-panel__body grid min-h-0 flex-auto auto-rows-max grid-cols-1 content-start gap-4 overflow-y-auto p-3 pb-5">
        {props.objective && (
          <section>
            {heading('coworkSummaryGoal')}
            <p className="break-words px-2 text-sm leading-6 text-foreground">{props.objective}</p>
          </section>
        )}
        {props.progress && (
          <SessionProgressCard
            key={props.progress.card.sessionKey}
            card={props.progress.card}
            runState={props.progress.runState}
            onRefresh={props.progress.onRefresh}
          />
        )}
        {(props.tasks.length > 0 || props.subtaskReadError) && (
          <section>
            {heading('coworkSummarySubagents')}
            <button
              type="button"
              className="session-summary-panel__action flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              aria-label={subagentsLabel}
              onClick={props.onOpenSubagents}
            >
              <span aria-hidden="true" className="flex shrink-0 items-center gap-1">
                {props.tasks.slice(0, 4).map(task => (
                  <SubagentIcon key={task.id} identity={task.id} className="h-4 w-4" />
                ))}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 leading-5 tabular-nums">
                {props.subtaskReadError
                  ? subagentsLabel
                  : visibleSubagentStatuses.map(status => (
                      <span
                        key={status.key}
                        className={`whitespace-nowrap ${status.count ? status.className : 'text-muted'}`}
                      >
                        {status.label}
                      </span>
                    ))}
              </span>
            </button>
          </section>
        )}
        <section>
          <div className="flex items-center justify-between gap-2 px-2 pb-1">
            <h3 className="text-xs font-medium text-secondary">
              {i18nService.t('coworkSummaryOutputs')}
            </h3>
            {!props.resources?.outputs.length &&
              !props.resources?.outputsUnavailable &&
              !props.resources?.omittedOversized && (
                <span className="shrink-0 text-[11px] leading-4 text-secondary">
                  {i18nService.t('coworkSummaryOutputsNone')}
                </span>
              )}
          </div>
          {!!props.resources?.outputs.length && (
            <ResourceRows
              key={`${props.sessionId}:outputs`}
              items={props.resources.outputs}
              onOpen={props.onOpenResource}
              onViewAll={() => props.onOpenResourceList('outputs')}
            />
          )}
          {props.resources?.outputsUnavailable && (
            <p role="status" className="px-2 py-2 text-xs text-muted">
              {i18nService.t('coworkSummaryOutputsUnavailable')}
            </p>
          )}
          {props.resources?.omittedOversized && (
            <p className="px-2 py-2 text-xs text-muted">
              {i18nService.t('coworkSummaryOutputsPartial')}
            </p>
          )}
        </section>
        {!!props.resources?.sources.length && (
          <section>
            {heading('coworkSummarySources')}
            <ResourceRows
              key={`${props.sessionId}:sources`}
              items={props.resources.sources}
              onOpen={props.onOpenResource}
              onViewAll={() => props.onOpenResourceList('sources')}
            />
          </section>
        )}
        {props.pluginEntries}
      </div>
      <button
        type="button"
        aria-label={i18nService.t('coworkSummaryResize')}
        title={i18nService.t('coworkSummaryResize')}
        className="absolute bottom-0 left-0 h-5 w-5 touch-none cursor-nesw-resize rounded-bl-xl text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        onPointerDown={event => {
          if (event.button !== 0) return;
          const bounds = panelRef.current?.getBoundingClientRect();
          if (!bounds) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          resizeStart.current = {
            x: native ? event.screenX : event.clientX,
            y: native ? event.screenY : event.clientY,
            width: bounds.width,
            height: bounds.height,
          };
        }}
        onPointerMove={event => {
          const start = resizeStart.current;
          if (!start) return;
          resizePanel(
            start.width + start.x - (native ? event.screenX : event.clientX),
            start.height + (native ? event.screenY : event.clientY) - start.y,
          );
        }}
        onPointerUp={event => {
          resizeStart.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onLostPointerCapture={() => {
          resizeStart.current = null;
        }}
        onPointerCancel={() => {
          resizeStart.current = null;
        }}
        onKeyDown={event => {
          const bounds = panelRef.current?.getBoundingClientRect();
          if (!bounds || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))
            return;
          event.preventDefault();
          resizePanel(
            bounds.width + (event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0),
            bounds.height + (event.key === 'ArrowDown' ? 16 : event.key === 'ArrowUp' ? -16 : 0),
          );
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
        >
          <path d="M4 9v7h7M4 12l4 4" />
        </svg>
      </button>
    </aside>
  );
  return (
    <>
      <div ref={setInlineHost} className="contents" />
      {native && (
        <span ref={placementRef} aria-hidden="true" className="pointer-events-none absolute right-0 top-full mt-2" />
      )}
      {createPortal(
        <OwnerDocumentContext.Provider value={native?.layer.ownerDocument ?? ownerDocument}>
          {panel}
        </OwnerDocumentContext.Provider>,
        content,
      )}
    </>
  );
}
