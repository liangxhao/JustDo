import {
  getBrowserFilePreviewKind,
  getPreviewableFileExtension,
  isBrowserFilePreview,
  UNSUPPORTED_ENCODING_PREVIEW_KIND,
} from '@shared/preview/filePreview';
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
} from 'react';

import type { ManagedMcpAppOpen } from '@/libs/openclaw-chat/components/mcp-app/view';
import { i18nService } from '@/services/i18n';

import type { OpenMcpAppFile } from '../mcpApps/fileApps';
import type { FilePreview } from './FilePreviewDrawer';
import {
  FILE_PREVIEW_EVENT,
  isCurrentFilePreviewRequest,
  listenForResourceFilePreviews,
} from './filePreviewNavigation';
import { createImageFilePreview, IMAGE_PREVIEW_EVENT, isImageFilePath } from './imageFilePreview';

export interface OpenFilePreviewOptions {
  filePath: string;
  appHandlerId?: string;
  keepWorkspaceFilesOpen?: boolean;
  workingDirectory?: string;
  openUnsupportedInSystem?: boolean;
  managed?: ManagedMcpAppOpen;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}

interface FilePreviewEventsOptions {
  currentSessionIdRef: MutableRefObject<string | null>;
  fileDisplayTabId: (filePath: string) => string;
  filePreviewRequestIdRef: MutableRefObject<number>;
  filePreviewsRef: MutableRefObject<FilePreview[]>;
  unsupportedFilePreviewsRef: MutableRefObject<string[]>;
  setFilePreviews: Dispatch<SetStateAction<FilePreview[]>>;
  setIsDisplayPanelOpen: Dispatch<SetStateAction<boolean>>;
  setIsWorkspaceFilesOpen: Dispatch<SetStateAction<boolean>>;
  setPreferredDisplayTabId: Dispatch<SetStateAction<string | null>>;
  setUnsupportedFilePreviews: Dispatch<SetStateAction<string[]>>;
  openAppFile?: OpenMcpAppFile;
  trackResourcePreview?: (id: string) => void;
}

export function useFilePreviewEvents({
  currentSessionIdRef,
  fileDisplayTabId,
  filePreviewRequestIdRef,
  filePreviewsRef,
  unsupportedFilePreviewsRef,
  setFilePreviews,
  setIsDisplayPanelOpen,
  setIsWorkspaceFilesOpen,
  setPreferredDisplayTabId,
  setUnsupportedFilePreviews,
  openAppFile,
  trackResourcePreview,
}: FilePreviewEventsOptions) {
  const openImage = useCallback(
    (src: string, label = '', workingDirectory?: string, keepWorkspaceFilesOpen = true) => {
      const preview = createImageFilePreview(src, label, workingDirectory);
      if (!preview) return;
      filePreviewRequestIdRef.current += 1;
      const existing = filePreviewsRef.current.find(
        item =>
          item.kind === 'image' && (item.src === preview.src || item.filePath === preview.filePath),
      );
      if (!existing) {
        filePreviewsRef.current = [...filePreviewsRef.current, preview];
        setFilePreviews(current => [...current, preview]);
      }
      if (!keepWorkspaceFilesOpen) setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(fileDisplayTabId(existing?.filePath ?? preview.filePath));
      setIsDisplayPanelOpen(true);
    },
    [
      fileDisplayTabId,
      filePreviewRequestIdRef,
      filePreviewsRef,
      setFilePreviews,
      setIsDisplayPanelOpen,
      setIsWorkspaceFilesOpen,
      setPreferredDisplayTabId,
    ],
  );
  const openFilePreview = useCallback(
    async (detail: OpenFilePreviewOptions) => {
      if (!detail?.filePath || detail.isCurrent?.() === false || detail.signal?.aborted) return false;
      if (!detail.appHandlerId && isImageFilePath(detail.filePath)) {
        openImage(detail.filePath, '', detail.workingDirectory, detail.keepWorkspaceFilesOpen);
        return true;
      }
      const activeRequestId = ++filePreviewRequestIdRef.current;
      const sourceSessionId = currentSessionIdRef.current;
      const requestIsCurrent = () =>
        !detail.signal?.aborted && detail.isCurrent?.() !== false &&
        isCurrentFilePreviewRequest(
          activeRequestId,
          filePreviewRequestIdRef.current,
          sourceSessionId,
          currentSessionIdRef.current,
        );
      const openInSystem = async () => {
        if (!requestIsCurrent()) return false;
        try {
          const result = await window.electron.shell.openPath(
            detail.filePath!,
            detail.workingDirectory,
          );
          if (!result.success && requestIsCurrent()) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', {
                detail: result.notFound
                  ? i18nService
                      .t('coworkAttachmentNotFound')
                      .replace('{filepath}', detail.filePath!)
                  : i18nService.t('coworkUnsupportedFileOpenFailed'),
              }),
            );
          }
          return result.success;
        } catch {
          if (requestIsCurrent()) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', {
                detail: i18nService.t('coworkUnsupportedFileOpenFailed'),
              }),
            );
          }
          return false;
        }
      };
      const requestedTabId = fileDisplayTabId(detail.filePath);
      const existingPreview = filePreviewsRef.current.find(
        preview => fileDisplayTabId(preview.filePath) === requestedTabId,
      );
      const existingUnsupportedPreview = unsupportedFilePreviewsRef.current.find(
        filePath =>
          !getBrowserFilePreviewKind(detail.filePath!) &&
          !getPreviewableFileExtension(detail.filePath!) &&
          fileDisplayTabId(filePath) === requestedTabId,
      );
      let result: Awaited<ReturnType<typeof window.electron.shell.readPreviewFile>>;
      try {
        if (
          detail.appHandlerId ||
          (!existingPreview &&
            !getBrowserFilePreviewKind(detail.filePath) &&
            !detail.openUnsupportedInSystem &&
            openAppFile)
        ) {
          const opened = await openAppFile?.({
            filePath: detail.filePath,
            isCurrent: requestIsCurrent,
            ...(detail.appHandlerId ? { handlerId: detail.appHandlerId } : {}),
            ...(detail.managed ? { managed: detail.managed, signal: detail.signal } : {}),
          });
          if (opened) {
            if (requestIsCurrent() && detail.keepWorkspaceFilesOpen === false)
              setIsWorkspaceFilesOpen(false);
            return true;
          }
          if (!requestIsCurrent()) return false;
          if (detail.appHandlerId) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', { detail: i18nService.t('mcpAppsUnavailable') }),
            );
            return false;
          }
        }
        if (existingPreview || existingUnsupportedPreview) {
          if (!existingPreview && detail.openUnsupportedInSystem) {
            return openInSystem();
          }
          if (detail.keepWorkspaceFilesOpen === false) setIsWorkspaceFilesOpen(false);
          setPreferredDisplayTabId(requestedTabId);
          setIsDisplayPanelOpen(true);
          return true;
        }
        result = await window.electron.shell.readPreviewFile(
          detail.filePath,
          detail.workingDirectory,
        );
      } catch {
        if (requestIsCurrent()) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkFilePreviewFailed'),
            }),
          );
        }
        return false;
      }
      const mismatchedPath = detail.managed && result.success &&
        result.filePath !== detail.managed.filePath;
      const editToken = result.success && 'editToken' in result ? result.editToken : null;
      if (!requestIsCurrent() || mismatchedPath) {
        if (editToken) {
          void window.electron.shell
            .revokePreviewFileEdit(editToken)
            .catch((): undefined => undefined);
        }
        return false;
      }
      if (result.success) {
        const resolvedTabId = fileDisplayTabId(result.filePath);
        const duplicate = filePreviewsRef.current.find(
          preview => fileDisplayTabId(preview.filePath) === resolvedTabId,
        );
        if (duplicate) {
          if (editToken) {
            void window.electron.shell
              .revokePreviewFileEdit(editToken)
              .catch((): undefined => undefined);
          }
          if (detail.keepWorkspaceFilesOpen === false) setIsWorkspaceFilesOpen(false);
          setPreferredDisplayTabId(resolvedTabId);
          setIsDisplayPanelOpen(true);
          return true;
        }
        const preview: FilePreview = isBrowserFilePreview(result)
          ? {
              kind: result.kind,
              filePath: result.filePath,
              url: result.url,
            }
          : result.kind === UNSUPPORTED_ENCODING_PREVIEW_KIND
            ? { kind: result.kind, filePath: result.filePath }
            : {
                content: result.content,
                editToken: result.editToken,
                filePath: result.filePath,
                version: result.version,
              };
        setFilePreviews(current => [...current, preview]);
        if (isBrowserFilePreview(result) || getPreviewableFileExtension(result.filePath)) {
          setUnsupportedFilePreviews(current =>
            current.filter(filePath => fileDisplayTabId(filePath) !== resolvedTabId),
          );
        }
        if (detail.keepWorkspaceFilesOpen === false) setIsWorkspaceFilesOpen(false);
        setPreferredDisplayTabId(resolvedTabId);
        setIsDisplayPanelOpen(true);
        return true;
      }
      if (detail.openUnsupportedInSystem && (result.unsupportedType || result.tooLarge)) {
        return openInSystem();
      }
      if (result.unsupportedType) {
        setUnsupportedFilePreviews(current =>
          current.some(filePath => fileDisplayTabId(filePath) === requestedTabId)
            ? current
            : [...current, detail.filePath!],
        );
        if (detail.keepWorkspaceFilesOpen === false) setIsWorkspaceFilesOpen(false);
        setPreferredDisplayTabId(requestedTabId);
        setIsDisplayPanelOpen(true);
        return true;
      }
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: result.notFound
            ? i18nService.t('coworkAttachmentNotFound').replace('{filepath}', detail.filePath)
            : result.tooLarge
              ? i18nService.t('coworkFilePreviewTooLarge')
              : result.error || i18nService.t('coworkFilePreviewFailed'),
        }),
      );
      return false;
    },
    [
      currentSessionIdRef,
      fileDisplayTabId,
      filePreviewRequestIdRef,
      filePreviewsRef,
      unsupportedFilePreviewsRef,
      setFilePreviews,
      setIsDisplayPanelOpen,
      setIsWorkspaceFilesOpen,
      setPreferredDisplayTabId,
      setUnsupportedFilePreviews,
      openAppFile,
      openImage,
    ],
  );
  useEffect(
    () =>
      listenForResourceFilePreviews(({ preview, sessionId, isCurrent }) => {
        if (!trackResourcePreview || sessionId !== currentSessionIdRef.current || !isCurrent())
          return;
        const { id } = preview.resourcePreview;
        let prepared: FilePreview;
        if (preview.kind === 'text' && typeof preview.content === 'string' && preview.version) {
          prepared = {
            kind: 'text',
            filePath: preview.filePath,
            content: preview.content,
            editToken: '',
            version: preview.version,
            resourcePreviewId: id,
          };
        } else if (preview.kind === 'image' && preview.url) {
          prepared = {
            kind: 'image',
            filePath: preview.filePath,
            src: preview.url,
            label: preview.resourcePreview.name,
            resourcePreviewId: id,
          };
        } else if (isBrowserFilePreview(preview) && preview.url) {
          prepared = {
            kind: preview.kind,
            filePath: preview.filePath,
            url: preview.url,
            resourcePreviewId: id,
          };
        } else if (preview.kind === 'unsupported') {
          prepared = { kind: 'unsupported', filePath: preview.filePath, resourcePreviewId: id };
        } else return Promise.resolve(false);
        filePreviewRequestIdRef.current += 1;
        trackResourcePreview(id);
        setFilePreviews(current => [...current, prepared]);
        setPreferredDisplayTabId(fileDisplayTabId(preview.filePath));
        setIsDisplayPanelOpen(true);
        return Promise.resolve(true);
      }),
    [
      currentSessionIdRef,
      fileDisplayTabId,
      filePreviewRequestIdRef,
      setFilePreviews,
      setPreferredDisplayTabId,
      setIsDisplayPanelOpen,
      trackResourcePreview,
    ],
  );

  useEffect(() => {
    const handlePreviewImage = (event: Event) => {
      const detail = (event as CustomEvent<{ src: string; alt?: string }>).detail;
      if (typeof detail?.src === 'string') openImage(detail.src, detail.alt);
    };
    const handlePreviewFile = (event: Event) => {
      const detail = (event as CustomEvent<OpenFilePreviewOptions & {
        sessionId?: string | null;
        respond?: (result: Promise<boolean>) => void;
      }>).detail;
      if (!detail || event.defaultPrevented) return;
      if (detail.managed) {
        if (detail.sessionId !== currentSessionIdRef.current || !detail.respond) return;
        event.preventDefault();
        detail.respond(openFilePreview(detail));
      } else void openFilePreview(detail);
    };
    window.addEventListener(FILE_PREVIEW_EVENT, handlePreviewFile);
    window.addEventListener(IMAGE_PREVIEW_EVENT, handlePreviewImage);
    return () => {
      window.removeEventListener(FILE_PREVIEW_EVENT, handlePreviewFile);
      window.removeEventListener(IMAGE_PREVIEW_EVENT, handlePreviewImage);
    };
  }, [currentSessionIdRef, openFilePreview, openImage]);
  return { openFilePreview };
}
